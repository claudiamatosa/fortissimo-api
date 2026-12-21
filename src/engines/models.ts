import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Model } from '@claudiamatosa/fortissimo-core/engine/models';
import { EngineError } from '@claudiamatosa/fortissimo-core/engine/types';

export type { Model };

type Reason = 'download' | 'reading-download';

/** Downloads in progress, by file, so that two calls for one model share one download. */
const running = new Map<string, Promise<string>>();

async function hashOfFile(path: string): Promise<string | undefined> {
  const hash = createHash('sha256');
  try {
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  return hash.digest('hex');
}

async function download(
  model: Model,
  path: string,
  reason: Reason,
  onBytes: ((received: number) => void) | undefined,
  signal: AbortSignal | undefined,
  fetcher: typeof fetch,
): Promise<void> {
  const part = `${path}.part`;
  try {
    const response = await fetcher(model.url, { signal, redirect: 'follow' });
    if (!response.ok || !response.body)
      throw new EngineError(reason, `The model request ended with ${response.status}.`);
    const hash = createHash('sha256');
    let received = 0;
    const file = await open(part, 'w');
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > model.bytes) {
          await reader.cancel();
          throw new EngineError(reason, 'The model is longer than expected.');
        }
        hash.update(value);
        await file.write(value);
        onBytes?.(received);
      }
    } finally {
      await file.close();
    }
    if (received !== model.bytes) throw new EngineError(reason, 'The model is shorter than expected.');
    if (hash.digest('hex') !== model.sha256) throw new EngineError(reason, 'The model has the wrong fingerprint.');
    await rename(part, path);
  } catch (error) {
    await rm(part, { force: true });
    if (signal?.aborted) throw signal.reason;
    if (error instanceof EngineError) throw error;
    throw new EngineError(reason, error instanceof Error ? error.message : undefined);
  }
}

/** The path of the model on disk, downloading it first if needed. Rejects with EngineError(reason). */
export async function modelPath(
  model: Model,
  dir: string,
  reason: Reason,
  onBytes?: (received: number) => void,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  if (!/^[0-9a-f]{64}$/.test(model.sha256)) throw new EngineError(reason, 'The model fingerprint is not valid.');
  signal?.throwIfAborted();
  const path = join(dir, `${model.sha256}.onnx`);
  const existing = running.get(path);
  if (existing) return existing;
  const work = (async () => {
    await mkdir(dir, { recursive: true });
    if ((await hashOfFile(path)) === model.sha256) return path;
    await rm(path, { force: true });
    await download(model, path, reason, onBytes, signal, fetcher);
    return path;
  })();
  running.set(path, work);
  try {
    return await work;
  } finally {
    running.delete(path);
  }
}
