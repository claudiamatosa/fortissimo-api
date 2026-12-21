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
  /** A job has taken these uploads, so they no longer expire and no longer count as waiting. */
  take(ids: string[]): void;
  /** True when as many uploads wait for a job as the store allows. */
  full(): boolean;
  /** Clears the timers. The files stay on disk until the next start. */
  close(): Promise<void>;
}

export interface StoreOptions {
  /** Minutes after which an upload that no job has taken is deleted. Without it, uploads do not expire. */
  keepMinutes?: number;
  /** The most uploads that may wait for a job at once. Without it, there is no limit. */
  waiting?: number;
}

export class TooManyWaiting extends Error {
  constructor(limit: number) {
    super(`${limit} uploads are already waiting for a job.`);
    this.name = 'TooManyWaiting';
  }
}

export class TooLarge extends Error {
  constructor(limitBytes: number) {
    super(`The file is larger than ${limitBytes} bytes.`);
    this.name = 'TooLarge';
  }
}

/** Empties the folder first: files from before a restart belong to no job. */
export async function openFileStore(dir: string, options: StoreOptions = {}): Promise<FileStore> {
  const folder = join(dir, 'files');
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });

  const issued = new Map<string, StoredFile>();
  // Uploads that no job has taken, each with the timer that deletes it. A place is held while the upload is written.
  const waiting = new Map<string, NodeJS.Timeout | undefined>();
  let places = 0;

  const release = (id: string) => {
    clearTimeout(waiting.get(id));
    waiting.delete(id);
  };

  const full = () => options.waiting !== undefined && places >= options.waiting;

  const issue = (name: string, bytes: number, id: string, result?: true): StoredFile => {
    const file: StoredFile = { id, name, bytes, path: join(folder, id), ...(result && { result }) };
    issued.set(id, file);
    return file;
  };

  const remove = async (ids: string[]) => {
    for (const id of ids) {
      const file = issued.get(id);
      if (!file) continue;
      issued.delete(id);
      if (waiting.has(id)) {
        release(id);
        places--;
      }
      await rm(file.path, { force: true });
    }
  };

  return {
    full,

    async add(name, content, limitBytes) {
      if (full()) throw new TooManyWaiting(options.waiting as number);
      places++;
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
        places--;
        await rm(path, { force: true });
        throw error;
      }
      const file = issue(name, bytes, id);
      let timer: NodeJS.Timeout | undefined;
      if (options.keepMinutes !== undefined) {
        // The timer does not keep the process alive.
        timer = setTimeout(() => void remove([id]), options.keepMinutes * 60_000);
        timer.unref();
      }
      waiting.set(id, timer);
      return file;
    },

    async addBytes(name, content) {
      const id = randomUUID();
      await writeFile(join(folder, id), content);
      return issue(name, content.length, id, true);
    },

    get: (id) => issued.get(id),

    remove,

    take(ids) {
      for (const id of ids) {
        if (!waiting.has(id)) continue;
        release(id);
        places--;
      }
    },

    async close() {
      for (const timer of waiting.values()) clearTimeout(timer);
      waiting.clear();
    },
  };
}
