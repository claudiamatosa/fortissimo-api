import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { describeError, log } from '../log.ts';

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
  /** Removes each file; a file that can't be deleted is logged, and the others are still removed. */
  remove(ids: string[]): Promise<void>;
  /**
   * A job has taken these uploads, so they no longer expire and no longer hold a place. The bytes still count until
   * they are removed, which the queue does when the job ends, because the files are on disk until then.
   */
  take(ids: string[]): void;
  /** True when as many uploads wait for a job as the store allows. */
  full(): boolean;
  /** True when the bytes that `waitingBytes` counts have reached the limit. */
  fullBytes(): boolean;
  /**
   * The bytes of the uploads that wait for a job or are used by a job that has not ended, and of those that arrive. A
   * result is not counted.
   */
  waitingBytes(): number;
  /** Clears the timers. The files stay on disk until the next start. */
  close(): Promise<void>;
}

export interface StoreOptions {
  /** Minutes after which an upload that no job has taken is deleted. Without it, uploads do not expire. */
  keepMinutes?: number;
  /** The most uploads that may wait for a job at once. Without it, there is no limit. */
  waiting?: number;
  /**
   * The most bytes that the uploads that wait for a job or are used by a job that has not ended may hold together.
   * Without it, there is no limit.
   */
  maxBytes?: number;
}

export class TooManyWaiting extends Error {
  constructor(limit: number) {
    super(`${limit} uploads are already waiting for a job.`);
    this.name = 'TooManyWaiting';
  }
}

export class TooManyBytes extends Error {
  constructor(limitBytes: number) {
    super(`The uploads that wait for a job or are used by a job already hold ${limitBytes} bytes.`);
    this.name = 'TooManyBytes';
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
  // Absolute, so that a file opened by path in another thread is the same file whatever the working folder.
  const folder = resolve(dir, 'files');
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });

  const issued = new Map<string, StoredFile>();
  // Uploads that no job has taken, each with the timer that deletes it. A place is held while the upload is written.
  const waiting = new Map<string, NodeJS.Timeout | undefined>();
  let places = 0;
  // Uploads that a job has taken, which hold bytes but no place, until they are removed.
  const taken = new Set<string>();
  // Bytes of the uploads that wait or are taken, plus the bytes already written of those that arrive. A chunk is
  // counted before it is written, in one step with the check, so that uploads at the same moment can't together pass
  // the limit.
  let held = 0;

  const release = (id: string) => {
    clearTimeout(waiting.get(id));
    waiting.delete(id);
  };

  const full = () => options.waiting !== undefined && places >= options.waiting;

  const fullBytes = () => options.maxBytes !== undefined && held >= options.maxBytes;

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
        held -= file.bytes;
      } else if (taken.delete(id)) {
        held -= file.bytes;
      }
      try {
        await rm(file.path, { force: true });
      } catch (error) {
        // The bytes are no longer counted and the other files are still removed. A file that is left is gone at the
        // next start, which empties the folder.
        log(`A file of the store could not be removed: ${describeError(error)}`);
      }
    }
  };

  return {
    full,

    fullBytes,

    waitingBytes: () => held,

    async add(name, content, limitBytes) {
      if (full()) throw new TooManyWaiting(options.waiting as number);
      if (fullBytes()) throw new TooManyBytes(options.maxBytes as number);
      places++;
      const id = randomUUID();
      const path = join(folder, id);
      let bytes = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          if (bytes + chunk.length > limitBytes) return done(new TooLarge(limitBytes));
          if (options.maxBytes !== undefined && held + chunk.length > options.maxBytes) {
            return done(new TooManyBytes(options.maxBytes));
          }
          bytes += chunk.length;
          held += chunk.length;
          done(null, chunk);
        },
      });
      try {
        await pipeline(content, counter, createWriteStream(path));
      } catch (error) {
        places--;
        held -= bytes;
        await rm(path, { force: true });
        throw error;
      }
      const file = issue(name, bytes, id);
      let timer: NodeJS.Timeout | undefined;
      if (options.keepMinutes !== undefined) {
        // The timer does not keep the process alive. A file that can't be removed is gone at the next start, which
        // empties the folder: a rejection here would end the process.
        timer = setTimeout(() => remove([id]).catch(() => {}), options.keepMinutes * 60_000);
        timer.unref();
      }
      waiting.set(id, timer);
      return file;
    },

    async addBytes(name, content) {
      const id = randomUUID();
      const path = join(folder, id);
      try {
        await writeFile(path, content);
      } catch (error) {
        // A part written before the failure, such as on a full disk, is removed.
        await rm(path, { force: true }).catch(() => {});
        throw error;
      }
      return issue(name, content.length, id, true);
    },

    get: (id) => issued.get(id),

    remove,

    take(ids) {
      for (const id of ids) {
        if (!waiting.has(id)) continue;
        release(id);
        places--;
        taken.add(id);
      }
    },

    async close() {
      for (const timer of waiting.values()) clearTimeout(timer);
      waiting.clear();
    },
  };
}
