import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FileStore, openFileStore, TooLarge } from './fileStore.ts';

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
