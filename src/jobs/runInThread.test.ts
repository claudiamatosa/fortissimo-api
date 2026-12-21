import { execFileSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { EngineError } from '@claudiamatosa/fortissimo-core/engine/types';
import { afterEach, describe, expect, it } from 'vitest';
import type { EngineUpdate } from '../engines/types.ts';
import type { FileStore, StoredFile } from '../files/fileStore.ts';
import { runningPrograms, until } from '../test/programs.ts';
import { tempDir } from '../test/tempDir.ts';
import { createQueue } from './queue.ts';
import { runInThread } from './runInThread.ts';
import type { JobInput } from './types.ts';

const file = (name: string): StoredFile => ({ id: name, name, bytes: 1, path: `/nowhere/${name}` });
const recording = (name: string): JobInput => ({ kind: 'recording', file: file(name) });
const sheet = (name: string): JobInput => ({ kind: 'sheet', files: [file(name)] });
const never = new AbortController().signal;
const ignore = () => {};

/** Node has no counter of threads. Each one shows as a message port among the active resources. */
const threads = () => process.getActiveResourcesInfo().filter((name) => name === 'MessagePort').length;

const run = runInThread('stand-in', '/nowhere');

describe('runInThread', () => {
  it('resolves with the result of the engine, passes updates on and ends the thread', async () => {
    const before = threads();
    const updates: EngineUpdate[] = [];
    const result = await run(recording('song.mp3'), (u) => updates.push(u), never);
    expect(result.kind).toBe('recording');
    if (result.kind !== 'recording') return;
    expect(result.notes).toHaveLength(16);
    expect(result.backing).toBeInstanceOf(Uint8Array);
    expect(String.fromCharCode(...result.backing.slice(0, 4))).toBe('RIFF');
    expect(updates).toHaveLength(8);
    expect(updates[0]).toEqual({ step: 'tools', fraction: 0 });
    expect(threads()).toBe(before);
  });

  it('gives a backing that is a whole buffer, not a part of one', async () => {
    const result = await run(recording('song.mp3'), ignore, never);
    if (result.kind !== 'recording') throw new Error('Expected a recording.');
    expect(result.backing.byteOffset).toBe(0);
    expect(result.backing.byteLength).toBe(result.backing.buffer.byteLength);
  });

  it('resolves a sheet with the pages in the updates', async () => {
    const updates: EngineUpdate[] = [];
    const result = await run(sheet('score.pdf'), (u) => updates.push(u), never);
    expect(result).toMatchObject({ kind: 'sheet', title: 'Stand-in piece', hardToRead: false });
    expect(updates.at(-1)).toEqual({ step: 'writing', fraction: 1, pages: 2 });
  });

  it('rejects with the reason of an EngineError', async () => {
    const before = threads();
    const error = await run(recording('fail-no-melody.mp3'), ignore, never).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect(error).toMatchObject({ reason: 'no-melody' });
    expect(threads()).toBe(before);
  });

  it('rejects as "failed" when the thread exits without a result, and ends it', async () => {
    const before = threads();
    const error = await run(recording('crash.mp3'), ignore, never).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect(error).toMatchObject({ reason: 'failed' });
    expect(threads()).toBe(before);
  });

  it('rejects at once when the signal is aborted already, without starting a thread', async () => {
    const before = threads();
    const controller = new AbortController();
    controller.abort(new Error('stop'));
    await expect(run(recording('slow.mp3'), ignore, controller.signal)).rejects.toThrow('stop');
    expect(threads()).toBe(before);
  });

  it('ends a job that is aborted within a second, and the thread of it', async () => {
    const before = threads();
    const controller = new AbortController();
    const started = Date.now();
    const pending = run(recording('slow.mp3'), ignore, controller.signal);
    const caught = pending.catch((e: unknown) => e);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(threads()).toBe(before + 1);
    controller.abort(new Error('cancelled'));
    expect(await caught).toMatchObject({ message: 'cancelled' });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(threads()).toBe(before);
  });

  it('runs the real recording engine for the real engine: a file that is not there fails as unsupported before any model', async () => {
    // A stand-in would give a result for any name; the real engine reads the file first, and the file is not there.
    const real = runInThread('real', '/nowhere');
    const before = threads();
    const error = await real(recording('song.mp3'), ignore, never).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect(error).toMatchObject({ reason: 'unsupported' });
    expect(threads()).toBe(before);
  });

  it('runs the real sheet engine for the real engine: a file that is not there fails as unreadable before any model', async () => {
    // A stand-in would give a result for any name; the real engine checks the file first, and the file is not there.
    const real = runInThread('real', '/nowhere');
    const before = threads();
    const error = await real(sheet('score.pdf'), ignore, never).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect(error).toMatchObject({ reason: 'unreadable' });
    expect(threads()).toBe(before);
  });

  describe('the cause of a failure, which the queue logs', () => {
    const fixture = (name: string) => new URL(`../engines/fixtures/${name}`, import.meta.url).pathname;
    const at = (path: string): JobInput => ({ kind: 'recording', file: { id: 'x', name: 'x.mp3', bytes: 1, path } });
    afterEach(() => {
      delete process.env.FFPROBE_PATH;
    });

    it('is the message of the error for a fault of the server', async () => {
      // The thread copies the environment when it starts.
      process.env.FFPROBE_PATH = '/nowhere/ffprobe';
      const error = await runInThread('real', '/nowhere')(at(fixture('tone.mp3')), ignore, never).catch(
        (e: unknown) => e,
      );
      expect(error).toMatchObject({ reason: 'failed' });
      expect((error as Error).message).toContain('ffprobe is missing');
      expect((error as Error).message).toContain('ENOENT');
    });

    it('is not sent for a fault of the file, which can hold what the file holds', async () => {
      const error = await runInThread('real', '/nowhere')(at(fixture('not-audio.mp3')), ignore, never).catch(
        (e: unknown) => e,
      );
      expect(error).toMatchObject({ reason: 'unsupported', message: 'unsupported' });
    });

    it('has the exit code of a thread that ends without a result', async () => {
      const error = await run(recording('crash.mp3'), ignore, never).catch((e: unknown) => e);
      expect(error).toMatchObject({ reason: 'failed', message: expect.stringContaining('exited with code 1') });
    });
  });

  describe('the programs that a job starts', () => {
    afterEach(() => {
      // A test that fails leaves nothing running for the next one.
      for (const pid of runningPrograms()) process.kill(pid, 'SIGKILL');
    });

    it('are ended when the job is cancelled', async () => {
      const controller = new AbortController();
      const pending = run(recording('child.mp3'), ignore, controller.signal).catch((e: unknown) => e);
      await until(() => runningPrograms().length === 1);
      controller.abort(new Error('cancelled'));
      expect(await pending).toMatchObject({ message: 'cancelled' });
      expect(runningPrograms()).toEqual([]);
    });

    it('are ended when the thread of the job crashes', async () => {
      const before = threads();
      const error = await run(recording('child-crash.mp3'), ignore, never).catch((e: unknown) => e);
      expect(error).toMatchObject({ reason: 'failed' });
      expect(runningPrograms()).toEqual([]);
      expect(threads()).toBe(before);
    });

    it('are ended when the thread of the job is too busy to stop them itself', async () => {
      const controller = new AbortController();
      const pending = run(recording('child-busy.mp3'), ignore, controller.signal).catch((e: unknown) => e);
      await until(() => runningPrograms().length === 1);
      controller.abort(new Error('cancelled'));
      expect(await pending).toMatchObject({ message: 'cancelled' });
      expect(runningPrograms()).toEqual([]);
    });

    it('ffprobe of the real engine is ended when the job is cancelled while ffprobe waits for the file', async () => {
      // ffprobe waits for ever to open a named pipe that nothing writes to.
      const dir = await tempDir('programs-');
      const pipe = join(dir, 'pipe.mp3');
      execFileSync('mkfifo', [pipe]);
      const real = runInThread('real', '/nowhere');
      const controller = new AbortController();
      const input: JobInput = { kind: 'recording', file: { id: 'pipe', name: 'pipe.mp3', bytes: 1, path: pipe } };
      try {
        const pending = real(input, ignore, controller.signal).catch((e: unknown) => e);
        await until(() => runningPrograms().length === 1, 10_000);
        controller.abort(new Error('cancelled'));
        expect(await pending).toMatchObject({ message: 'cancelled' });
        expect(runningPrograms()).toEqual([]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe('in a queue', () => {
    const fakeFiles = () => {
      const removed: string[] = [];
      const files = {
        add: async () => file('x'),
        addBytes: async (name: string, bytes: Uint8Array) => ({ id: 'backing', name, bytes: bytes.length, path: '/x' }),
        get: () => undefined,
        take: () => {},
        full: () => false,
        fullBytes: () => false,
        waitingBytes: () => 0,
        close: async () => {},
        remove: async (ids: string[]) => {
          removed.push(...ids);
        },
      } satisfies FileStore;
      return { files, removed };
    };

    it('fails a job when the thread of the job dies, and goes on with the next job', async () => {
      const before = threads();
      const { files, removed } = fakeFiles();
      const queue = createQueue({ run, files, maxQueue: 3, keepMinutes: 10 });
      const crashed = queue.add(recording('crash.mp3'));
      const next = queue.add(recording('song.mp3'));
      await until(() => queue.get(next.id)?.state === 'DONE');
      expect(queue.get(crashed.id)).toMatchObject({ state: 'FAILED', failure: 'failed' });
      expect(removed).toContain('crash.mp3');
      expect(removed).toContain('song.mp3');
      expect(threads()).toBe(before);
      await queue.close();
    });

    it('ends the thread of a job that is cancelled, removes the uploads and starts the next job after it', async () => {
      const before = threads();
      const { files, removed } = fakeFiles();
      const queue = createQueue({ run, files, maxQueue: 3, keepMinutes: 10 });
      const slow = queue.add(recording('slow.mp3'));
      const next = queue.add(recording('song.mp3'));
      await until(() => threads() === before + 1);
      expect(queue.cancel(slow.id)?.state).toBe('CANCELLED');
      expect(removed).toEqual(['slow.mp3']);
      // At no moment are two threads alive.
      let most = 0;
      const watcher = setInterval(() => {
        most = Math.max(most, threads() - before);
      }, 1);
      await until(() => queue.get(next.id)?.state === 'DONE');
      clearInterval(watcher);
      expect(most).toBeLessThanOrEqual(1);
      expect(queue.get(slow.id)?.state).toBe('CANCELLED');
      expect(threads()).toBe(before);
      await queue.close();
    });

    it('ends the programs of the job that runs when it is closed, as on a shutdown of the server', async () => {
      const { files } = fakeFiles();
      const queue = createQueue({ run, files, maxQueue: 3, keepMinutes: 10 });
      queue.add(recording('child.mp3'));
      try {
        await until(() => runningPrograms().length === 1);
        await queue.close();
        expect(runningPrograms()).toEqual([]);
      } finally {
        for (const pid of runningPrograms()) process.kill(pid, 'SIGKILL');
      }
    });

    it('ends the programs of a job that passes the time limit, and runs the next job', async () => {
      const before = threads();
      const { files } = fakeFiles();
      // 0.005 minutes is 300 milliseconds.
      const queue = createQueue({ run, files, maxQueue: 3, keepMinutes: 10, maxJobMinutes: 0.005 });
      try {
        const stuck = queue.add(recording('child-busy.mp3'));
        const next = queue.add(recording('song.mp3'));
        await until(() => queue.get(next.id)?.state === 'DONE');
        expect(queue.get(stuck.id)).toMatchObject({ state: 'FAILED', failure: 'failed' });
        expect(runningPrograms()).toEqual([]);
        expect(threads()).toBe(before);
      } finally {
        await queue.close();
        for (const pid of runningPrograms()) process.kill(pid, 'SIGKILL');
      }
    });

    it('leaves no thread behind when it is closed while a job runs', async () => {
      const before = threads();
      const { files } = fakeFiles();
      const queue = createQueue({ run, files, maxQueue: 3, keepMinutes: 10 });
      const slow = queue.add(recording('slow.mp3'));
      queue.add(recording('song.mp3'));
      await until(() => threads() === before + 1);
      await queue.close();
      expect(threads()).toBe(before);
      expect(queue.get(slow.id)?.state).toBe('CANCELLED');
    });
  });
});
