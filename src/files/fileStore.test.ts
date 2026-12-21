import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FileStore, openFileStore, TooLarge, TooManyWaiting } from './fileStore.ts';

const root = join(import.meta.dirname, '../../.tmp');
let dir: string;
let store: FileStore;

const filesOnDisk = () => readdir(join(dir, 'files'));

beforeEach(async () => {
  await mkdir(root, { recursive: true });
  dir = await mkdtemp(join(root, 'file-store-'));
  store = await openFileStore(dir);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('add', () => {
  it('keeps the content under a generated name and returns the name and size', async () => {
    const file = await store.add('song.mp3', Readable.from([Buffer.from('abc'), Buffer.from('def')]), 100);

    expect(file.name).toBe('song.mp3');
    expect(file.bytes).toBe(6);
    expect(file.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(file.path).toBe(join(dir, 'files', file.id));
    expect(await readFile(file.path, 'utf8')).toBe('abcdef');
    expect(await filesOnDisk()).toEqual([file.id]);
    expect(store.get(file.id)).toEqual(file);
  });

  it('accepts a file of exactly the limit', async () => {
    const file = await store.add('a', Readable.from([Buffer.alloc(10)]), 10);
    expect(file.bytes).toBe(10);
  });

  it('rejects with TooLarge once the stream passes the limit and leaves nothing behind', async () => {
    const chunks = Readable.from([Buffer.alloc(6), Buffer.alloc(6), Buffer.alloc(6)]);

    await expect(store.add('big.pdf', chunks, 10)).rejects.toBeInstanceOf(TooLarge);
    expect(await filesOnDisk()).toEqual([]);
  });

  it('does not use the uploaded name on disk', async () => {
    const file = await store.add('../../evil', Readable.from([Buffer.from('x')]), 10);

    expect(file.path).toBe(join(dir, 'files', file.id));
    expect(await filesOnDisk()).toEqual([file.id]);
  });
});

describe('addBytes', () => {
  it('keeps the bytes', async () => {
    const file = await store.addBytes('result.musicxml', new TextEncoder().encode('<score/>'));

    expect(file.bytes).toBe(8);
    expect(await readFile(file.path, 'utf8')).toBe('<score/>');
    expect(store.get(file.id)).toEqual(file);
  });

  it('marks the file as made by the server, which an upload is not', async () => {
    const made = await store.addBytes('backing.wav', new Uint8Array([1]));
    const uploaded = await store.add('song.mp3', Readable.from([Buffer.from('x')]), 10);

    expect(made.result).toBe(true);
    expect(uploaded.result).toBeUndefined();
  });
});

describe('get', () => {
  it.each(['../x', '/etc/passwd', 'a/b', '..', '', randomUUID()])('returns undefined for %j', (id) => {
    expect(store.get(id)).toBeUndefined();
  });

  it('does not reach files that sit in the folder without being issued', async () => {
    await writeFile(join(dir, 'files', 'planted'), 'x');
    await writeFile(join(dir, 'secret'), 'x');

    expect(store.get('planted')).toBeUndefined();
    expect(store.get('../secret')).toBeUndefined();
  });
});

describe('remove', () => {
  it('deletes the files from disk and forgets them', async () => {
    const a = await store.addBytes('a', new Uint8Array([1]));
    const b = await store.addBytes('b', new Uint8Array([2]));

    await store.remove([a.id]);

    expect(await filesOnDisk()).toEqual([b.id]);
    expect(store.get(a.id)).toBeUndefined();
    expect(store.get(b.id)).toBeDefined();
  });

  it('ignores unknown IDs and paths, and never deletes outside the folder', async () => {
    await writeFile(join(dir, 'outside'), 'x');

    await store.remove(['../outside', '/etc/passwd', randomUUID()]);

    expect(await readFile(join(dir, 'outside'), 'utf8')).toBe('x');
  });
});

describe('openFileStore', () => {
  it('empties the folder of files left from before a restart', async () => {
    const old = await store.addBytes('old', new Uint8Array([1]));
    await writeFile(join(dir, 'files', 'stray'), 'x');
    await mkdir(join(dir, 'files', 'nested'));
    await writeFile(join(dir, 'files', 'nested', 'deep'), 'x');

    const reopened = await openFileStore(dir);

    expect(await filesOnDisk()).toEqual([]);
    expect(reopened.get(old.id)).toBeUndefined();
  });

  it('makes the folder when it is missing', async () => {
    const fresh = join(dir, 'new', 'place');
    await openFileStore(fresh);

    expect(await readdir(join(fresh, 'files'))).toEqual([]);
  });
});

describe('uploads that wait for a job', () => {
  const upload = (name = 'song.mp3') => store.add(name, Readable.from([Buffer.from('abc')]), 100);
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  afterEach(async () => {
    await store.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  it('deletes an upload that no job takes within the time', async () => {
    store = await openFileStore(dir, { keepMinutes: 5 });
    const file = await upload();

    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(store.get(file.id)).toBeUndefined();
    for (let tries = 0; (await filesOnDisk()).length > 0 && tries < 100; tries++) await settle();
    expect(await filesOnDisk()).toEqual([]);
  });

  it('keeps an upload that a job took, and does not count it as waiting any more', async () => {
    store = await openFileStore(dir, { keepMinutes: 5, waiting: 1 });
    const file = await upload();

    store.take([file.id]);
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(store.get(file.id)).toBeDefined();
    expect(store.full()).toBe(false);
  });

  it('keeps no timer running after close, and does not delete after it', async () => {
    store = await openFileStore(dir, { keepMinutes: 5 });
    const file = await upload();

    await store.close();

    expect(vi.getTimerCount()).toBe(0);
    expect(store.get(file.id)).toBeDefined();
  });

  it('does not keep the process alive with a timer', async () => {
    const unref = vi.fn();
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((...args: Parameters<typeof setTimeout>) => {
      const timer = real(...args);
      timer.unref = () => {
        unref();
        return timer;
      };
      return timer;
    }) as typeof setTimeout);
    store = await openFileStore(dir, { keepMinutes: 5 });

    await upload();

    expect(unref).toHaveBeenCalled();
  });

  it('refuses an upload when the most that may wait are waiting, until one is taken or has expired', async () => {
    store = await openFileStore(dir, { keepMinutes: 5, waiting: 2 });
    const first = await upload();
    await upload();

    expect(store.full()).toBe(true);
    await expect(upload()).rejects.toBeInstanceOf(TooManyWaiting);

    store.take([first.id]);
    expect(store.full()).toBe(false);
    await upload();
    expect(store.full()).toBe(true);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(store.full()).toBe(false);
  });

  it('does not count a file made by the server', async () => {
    store = await openFileStore(dir, { waiting: 1 });

    await store.addBytes('backing.wav', new Uint8Array([1]));

    expect(store.full()).toBe(false);
  });

  it('frees the place of an upload that failed', async () => {
    store = await openFileStore(dir, { waiting: 1 });

    await expect(store.add('big.mp3', Readable.from([Buffer.from('x'.repeat(50))]), 10)).rejects.toBeInstanceOf(
      TooLarge,
    );

    expect(store.full()).toBe(false);
  });
});
