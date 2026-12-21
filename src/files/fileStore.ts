import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface StoredFile {
  id: string;
  name: string;
  bytes: number;
  path: string;
  /** True for a file made by the server, such as a backing; an upload has no such mark. */
  result?: true;
}

export interface FileStore {
  /** Writes the stream to disk; rejects with TooLarge once it passes the limit, leaving nothing behind. */
  add(name: string, content: Readable, limitBytes: number): Promise<StoredFile>;
  /** Stores bytes made by the server, so it has no limit. */
  addBytes(name: string, content: Uint8Array): Promise<StoredFile>;
  /** Undefined for anything not issued by add or addBytes. */
  get(id: string): StoredFile | undefined;
  remove(ids: string[]): Promise<void>;
}

export class TooLarge extends Error {
  constructor(limitBytes: number) {
    super(`The file is larger than ${limitBytes} bytes.`);
    this.name = 'TooLarge';
  }
}

/** Empties the folder first: files from before a restart belong to no job. */
export async function openFileStore(dir: string): Promise<FileStore> {
  const folder = join(dir, 'files');
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });

  const issued = new Map<string, StoredFile>();

  const issue = (name: string, bytes: number, id: string, result?: true): StoredFile => {
    const file: StoredFile = { id, name, bytes, path: join(folder, id), ...(result && { result }) };
    issued.set(id, file);
    return file;
  };

  return {
    async add(name, content, limitBytes) {
      const id = randomUUID();
      const path = join(folder, id);
      let bytes = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          bytes += chunk.length;
          if (bytes > limitBytes) done(new TooLarge(limitBytes));
          else done(null, chunk);
        },
      });
      try {
        await pipeline(content, counter, createWriteStream(path));
      } catch (error) {
        await rm(path, { force: true });
        throw error;
      }
      return issue(name, bytes, id);
    },

    async addBytes(name, content) {
      const id = randomUUID();
      await writeFile(join(folder, id), content);
      return issue(name, content.length, id, true);
    },

    get: (id) => issued.get(id),

    async remove(ids) {
      for (const id of ids) {
        const file = issued.get(id);
        if (!file) continue;
        issued.delete(id);
        await rm(file.path, { force: true });
      }
    },
  };
}
