import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { type FileHandle, mkdir, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Model } from '@claudiamatosa/fortissimo-core/engine/models';
import { EngineError } from '@claudiamatosa/fortissimo-core/engine/types';

export type { Model };

type Reason = 'download' | 'reading-download';

interface Running {
  promise: Promise<string>;
  /** The signal of the call that started the download. */
  signal: AbortSignal | undefined;
  received: number;
  listeners: Set<(received: number) => void>;
}

/** Downloads in progress, by file, so that two calls for one model share one download. */
const running = new Map<string, Running>();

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

async function writeWhole(file: FileHandle, chunk: Uint8Array): Promise<void> {
  let at = 0;
  while (at < chunk.byteLength) {
    const { bytesWritten } = await file.write(chunk, at, chunk.byteLength - at);
    if (bytesWritten <= 0) throw new Error('Nothing could be written.');
    at += bytesWritten;
  }
}

async function download(
  model: Model,
  path: string,
  reason: Reason,
  entry: Running,
  signal: AbortSignal | undefined,
  fetcher: typeof fetch,
): Promise<void> {
  const part = `${path}.part`;
  try {
    const response = await fetcher(model.url, { signal, redirect: 'follow' });
    if (!response.ok || !response.body)
      throw new EngineError(reason, `The model request ended with ${response.status}.`);
    const hash = createHash('sha256');
    const file = await open(part, 'w');
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        entry.received += value.byteLength;
        if (entry.received > model.bytes) throw new EngineError(reason, 'The model is longer than expected.');
        hash.update(value);
        await writeWhole(file, value);
        for (const listener of entry.listeners) listener(entry.received);
      }
    } catch (error) {
      reader.cancel().catch(() => {});
      throw error;
    } finally {
      await file.close();
    }
    if (entry.received !== model.bytes) throw new EngineError(reason, 'The model is shorter than expected.');
    if (hash.digest('hex') !== model.sha256) throw new EngineError(reason, 'The model has the wrong fingerprint.');
    // The check is of the file as it is on disk, whatever happened between receiving and writing.
    if ((await hashOfFile(part)) !== model.sha256)
      throw new EngineError(reason, 'The model on disk is not the one received.');
    await rename(part, path);
  } catch (error) {
    await rm(part, { force: true }).catch(() => {});
    if (signal?.aborted) throw signal.reason;
    if (error instanceof EngineError) throw error;
    // The message of the error is not kept, because it is logged (see describeError); the cause is.
    throw Object.assign(new EngineError(reason, 'The model could not be downloaded or written.'), { cause: error });
  }
}

/** Waits for a shared download, ending at once with the reason of the signal of this caller if it aborts. */
function waitFor<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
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
  if (existing) {
    if (onBytes) {
      existing.listeners.add(onBytes);
      if (existing.received > 0) onBytes(existing.received);
    }
    try {
      return await waitFor(existing.promise, signal);
    } catch (error) {
      // The download stopped only because the first caller aborted: this caller starts it again.
      if (existing.signal?.aborted && error === existing.signal.reason && !signal?.aborted) {
        return modelPath(model, dir, reason, onBytes, signal, fetcher);
      }
      throw error;
    } finally {
      existing.listeners.delete(onBytes as never);
    }
  }
  const entry: Running = { promise: undefined as never, signal, received: 0, listeners: new Set() };
  if (onBytes) entry.listeners.add(onBytes);
  entry.promise = (async () => {
    try {
      await mkdir(dir, { recursive: true });
      if ((await hashOfFile(path)) === model.sha256) return path;
      await rm(path, { force: true, recursive: true });
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      throw Object.assign(new EngineError(reason, 'The folder of the models could not be read.'), { cause: error });
    }
    await download(model, path, reason, entry, signal, fetcher);
    return path;
  })();
  running.set(path, entry);
  try {
    return await entry.promise;
  } finally {
    running.delete(path);
  }
}
