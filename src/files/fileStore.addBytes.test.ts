import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFileStore } from './fileStore.ts';

// writeFile writes the first bytes and then fails, as on a disk that fills up while a backing is written.
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>();
  return {
    ...actual,
    writeFile: vi.fn(async (path: string, content: Uint8Array) => {
      await actual.writeFile(path, content.subarray(0, 10));
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC', syscall: 'write' });
    }),
  };
});

const root = join(import.meta.dirname, '../../.tmp');
let dir: string;

beforeEach(async () => {
  await mkdir(root, { recursive: true });
  dir = await mkdtemp(join(root, 'file-store-bytes-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('addBytes', () => {
  it('leaves no part of the file behind when writing fails, and rejects with the error', async () => {
    const store = await openFileStore(dir);

    await expect(store.addBytes('backing.wav', new Uint8Array(100))).rejects.toMatchObject({ code: 'ENOSPC' });

    expect(await readdir(join(dir, 'files'))).toEqual([]);
  });
});
