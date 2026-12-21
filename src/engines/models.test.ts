import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EngineError } from '@claudiamatosa/fortissimo-core/engine/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** How the next file written behaves: normally, or by losing the last byte of each chunk while reporting all written. */
const disk = vi.hoisted(() => ({ mode: 'normal' as 'normal' | 'short' | 'lose' }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      const write = handle.write.bind(handle) as (...a: unknown[]) => Promise<{ bytesWritten: number }>;
      handle.write = (async (buffer: Uint8Array, offset: number, length: number, position?: number | null) => {
        if (disk.mode === 'short') return write(buffer, offset, Math.min(length, 7), position);
        if (disk.mode === 'lose') {
          await write(buffer, offset, length - 1, position);
          return { bytesWritten: length, buffer };
        }
        return write(buffer, offset, length, position);
      }) as typeof handle.write;
      return handle;
    },
  };
});

import { type Model, modelPath } from './models.ts';

const content = Buffer.from('pretend this is a model'.repeat(100));
const model: Model = {
  url: 'https://example.test/model.onnx',
  bytes: content.length,
  sha256: createHash('sha256').update(content).digest('hex'),
};

function respond(body: Buffer, chunk = 500, init: ResponseInit = {}): Response {
  let at = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= body.length) return controller.close();
      controller.enqueue(new Uint8Array(body.subarray(at, at + chunk)));
      at += chunk;
    },
  });
  return new Response(stream, init);
}

let dir: string;
beforeEach(async () => {
  await mkdir('.tmp', { recursive: true });
  dir = await mkdtemp(join('.tmp', 'models-'));
});
afterEach(async () => {
  disk.mode = 'normal';
  await rm(dir, { recursive: true, force: true });
});

async function reasonOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => (error instanceof EngineError ? error.reason : error),
  );
}

describe('modelPath', () => {
  it('downloads a model once and fetches nothing the second time', async () => {
    const fetcher = vi.fn(async () => respond(content));
    const path = await modelPath(model, dir, 'download', undefined, undefined, fetcher);
    expect(path).toBe(join(dir, `${model.sha256}.onnx`));
    expect(await readFile(path)).toEqual(content);
    expect(await modelPath(model, dir, 'download', undefined, undefined, fetcher)).toBe(path);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(model.url, { signal: undefined, redirect: 'follow' });
    expect(await readdir(dir)).toEqual([`${model.sha256}.onnx`]);
  });

  it('creates the folder when it is missing', async () => {
    const inner = join(dir, 'a', 'b');
    await modelPath(model, inner, 'download', undefined, undefined, async () => respond(content));
    expect(await readdir(inner)).toEqual([`${model.sha256}.onnx`]);
  });

  it('reports the bytes received, up to the total', async () => {
    const seen: number[] = [];
    await modelPath(
      model,
      dir,
      'download',
      (n) => seen.push(n),
      undefined,
      async () => respond(content),
    );
    expect(seen.at(-1)).toBe(model.bytes);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });

  it('downloads again when the file on disk has the wrong fingerprint', async () => {
    await writeFile(join(dir, `${model.sha256}.onnx`), 'damaged');
    const fetcher = vi.fn(async () => respond(content));
    const path = await modelPath(model, dir, 'download', undefined, undefined, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await readFile(path)).toEqual(content);
  });

  it('replaces a .part file left by an earlier crash', async () => {
    await writeFile(join(dir, `${model.sha256}.onnx.part`), 'x'.repeat(5000));
    const path = await modelPath(model, dir, 'download', undefined, undefined, async () => respond(content));
    expect(await readFile(path)).toEqual(content);
    expect(await readdir(dir)).toEqual([`${model.sha256}.onnx`]);
  });

  it('shares one download between calls at the same time', async () => {
    const fetcher = vi.fn(async () => respond(content));
    const [a, b] = await Promise.all([
      modelPath(model, dir, 'download', undefined, undefined, fetcher),
      modelPath(model, dir, 'download', undefined, undefined, fetcher),
    ]);
    expect(a).toBe(b);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  describe.each([
    ['a failed request', async () => respond(content, 500, { status: 503 }), 'download'],
    ['a rejected request', async () => Promise.reject(new TypeError('offline')), 'reading-download'],
    ['a body that is too long', async () => respond(Buffer.concat([content, content])), 'download'],
    ['a body that is too short', async () => respond(content.subarray(0, 100)), 'reading-download'],
    ['a wrong fingerprint', async () => respond(Buffer.from('z'.repeat(content.length))), 'download'],
  ] as const)('with %s', (_name, fetcher, reason) => {
    it('rejects with the reason and leaves no file', async () => {
      expect(await reasonOf(modelPath(model, dir, reason, undefined, undefined, fetcher))).toBe(reason);
      expect(await readdir(dir)).toEqual([]);
    });
  });

  it('stops reading as soon as the body passes the expected length', async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(model.bytes));
      },
    });
    const reason = await reasonOf(
      modelPath(model, dir, 'download', undefined, undefined, async () => new Response(stream)),
    );
    expect(reason).toBe('download');
    expect(pulled).toBeLessThanOrEqual(3);
  });

  it('rejects a fingerprint that is not 64 hexadecimal digits, before any request', async () => {
    const fetcher = vi.fn(async () => respond(content));
    const bad = { ...model, sha256: '../../etc/passwd' };
    expect(await reasonOf(modelPath(bad, dir, 'download', undefined, undefined, fetcher))).toBe('download');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects with the reason of the signal when aborted, and removes the .part file', async () => {
    const controller = new AbortController();
    const why = new Error('stop');
    const fetcher = async () => {
      let sent = false;
      const stream = new ReadableStream<Uint8Array>({
        async pull(c) {
          if (!sent) {
            sent = true;
            c.enqueue(new Uint8Array(100));
            return;
          }
          controller.abort(why);
          c.error(why);
        },
      });
      return new Response(stream);
    };
    await expect(modelPath(model, dir, 'download', undefined, controller.signal, fetcher as typeof fetch)).rejects.toBe(
      why,
    );
    expect(await readdir(dir)).toEqual([]);
  });

  it('rejects at once with the reason of a signal that is already aborted', async () => {
    const fetcher = vi.fn(async () => respond(content));
    const why = new Error('early');
    await expect(modelPath(model, dir, 'download', undefined, AbortSignal.abort(why), fetcher)).rejects.toBe(why);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('writes whole chunks even when the disk accepts only a few bytes at a time', async () => {
    disk.mode = 'short';
    const path = await modelPath(model, dir, 'download', undefined, undefined, async () => respond(content));
    expect(await readFile(path)).toEqual(content);
  });

  it('rejects a file that differs on disk from what was received, and leaves nothing', async () => {
    disk.mode = 'lose';
    expect(await reasonOf(modelPath(model, dir, 'download', undefined, undefined, async () => respond(content)))).toBe(
      'download',
    );
    expect(await readdir(dir)).toEqual([]);
  });

  it('wraps a folder that cannot be made in the reason', async () => {
    await writeFile(join(dir, 'file'), 'x');
    expect(await reasonOf(modelPath(model, join(dir, 'file', 'inner'), 'download'))).toBe('download');
  });

  it('wraps a model path that cannot be read in the reason', async () => {
    await mkdir(join(dir, `${model.sha256}.onnx`));
    const fetcher = vi.fn(async () => respond(content));
    expect(await reasonOf(modelPath(model, dir, 'reading-download', undefined, undefined, fetcher))).toBe(
      'reading-download',
    );
  });

  it('does not keep a failure: the next call downloads again', async () => {
    const bad = vi.fn(async () => respond(content, 500, { status: 500 }));
    expect(await reasonOf(modelPath(model, dir, 'download', undefined, undefined, bad))).toBe('download');
    const good = vi.fn(async () => respond(content));
    await modelPath(model, dir, 'download', undefined, undefined, good);
    expect(good).toHaveBeenCalledTimes(1);
  });

  describe('a shared download', () => {
    /** A body that waits until `release` is called, so that two calls overlap. */
    function gated() {
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
        const stream = new ReadableStream<Uint8Array>({
          async pull(c) {
            await gate;
            if (init?.signal?.aborted) return c.error(init.signal.reason);
            c.enqueue(new Uint8Array(content));
            c.close();
          },
        });
        return new Response(stream);
      });
      return { fetcher: fetcher as unknown as typeof fetch, release, calls: fetcher };
    }

    it('ends the wait of a second caller with the reason of the signal of that caller', async () => {
      const { fetcher, release } = gated();
      const first = modelPath(model, dir, 'download', undefined, undefined, fetcher);
      const own = new AbortController();
      const why = new Error('own');
      const second = modelPath(model, dir, 'download', undefined, own.signal, fetcher);
      own.abort(why);
      await expect(second).rejects.toBe(why);
      release();
      expect(await first).toBe(join(dir, `${model.sha256}.onnx`));
    });

    it('does not reject a second caller with the abort of the first, and downloads again', async () => {
      const { fetcher, release, calls } = gated();
      const firstAbort = new AbortController();
      const why = new Error('first');
      const first = modelPath(model, dir, 'download', undefined, firstAbort.signal, fetcher);
      const second = modelPath(model, dir, 'download', undefined, undefined, fetcher);
      firstAbort.abort(why);
      release();
      await expect(first).rejects.toBe(why);
      expect(await second).toBe(join(dir, `${model.sha256}.onnx`));
      expect(calls).toHaveBeenCalledTimes(2);
    });

    it('reports the progress of the shared download to a second caller', async () => {
      const { fetcher, release } = gated();
      const seen: number[] = [];
      const first = modelPath(model, dir, 'download', undefined, undefined, fetcher);
      const second = modelPath(model, dir, 'download', (n) => seen.push(n), undefined, fetcher);
      release();
      await Promise.all([first, second]);
      expect(seen.at(-1)).toBe(model.bytes);
    });
  });

  it('cancels the reader when onBytes throws', async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new Uint8Array(10));
      },
      cancel() {
        cancelled = true;
      },
    });
    const boom = new Error('boom');
    expect(
      await reasonOf(
        modelPath(
          model,
          dir,
          'download',
          () => {
            throw boom;
          },
          undefined,
          async () => new Response(stream),
        ),
      ),
    ).toBe('download');
    expect(cancelled).toBe(true);
    expect(await readdir(dir)).toEqual([]);
  });
});
