import { EngineError } from '@claudiamatosa/fortissimo-core/engine/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineUpdate } from '../engines/types.ts';
import type { FileStore, StoredFile } from '../files/fileStore.ts';
import { captureLog } from '../test/log.ts';
import { createQueue, QueueFull, type Run } from './queue.ts';
import type { Job, JobInput, JobResult, RecordingResult, SheetResult } from './types.ts';

const file = (name: string): StoredFile => ({ id: `id-${name}`, name, bytes: 1, path: `/nowhere/${name}` });
const recordingInput = (name: string): JobInput => ({ kind: 'recording', file: file(name) });

const sheet: SheetResult = { kind: 'sheet', musicXml: '<x/>', movements: [{ measure: 0 }], hardToRead: false };
const recording: RecordingResult = {
  kind: 'recording',
  notes: [{ start: 0, end: 1, midi: 60 }],
  beats: { beats: [0, 0.5], beatsPerBar: 4, bpm: 120 },
  backing: new Uint8Array([1, 2, 3]),
};

interface Call {
  input: JobInput;
  onUpdate: (u: EngineUpdate) => void;
  signal: AbortSignal;
  resolve: (r: JobResult) => void;
  reject: (e: unknown) => void;
}

/** A run with jobs that end when the test ends them. A job that is aborted rejects, as a real run does. */
function fakeRun() {
  const calls: Call[] = [];
  const run: Run = (input, onUpdate, signal) =>
    new Promise<JobResult>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), { once: true });
      calls.push({ input, onUpdate, signal, resolve, reject });
    });
  return { run, calls };
}

function fakeFiles() {
  const removed: string[] = [];
  const added: string[] = [];
  const files: FileStore = {
    add: vi.fn(),
    addBytes: vi.fn(async (name: string) => {
      const stored = { id: `backing-${added.length}`, name, bytes: 3, path: '/nowhere/backing' };
      added.push(stored.id);
      return stored;
    }),
    get: vi.fn(),
    take: vi.fn(),
    full: vi.fn(() => false),
    fullBytes: vi.fn(() => false),
    waitingBytes: vi.fn(() => 0),
    close: vi.fn(async () => {}),
    remove: vi.fn(async (ids: string[]) => {
      removed.push(...ids);
    }),
  };
  return { files, removed, added };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe('queue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setup(options: { maxQueue?: number; keepMinutes?: number; maxJobMinutes?: number } = {}) {
    const { run, calls } = fakeRun();
    const store = fakeFiles();
    const queue = createQueue({ run, files: store.files, maxQueue: 5, keepMinutes: 10, ...options });
    return { queue, calls, ...store };
  }

  it('runs the first job at once and queues the second at position 1', () => {
    const { queue, calls } = setup();
    const first = queue.add(recordingInput('a'));
    const second = queue.add(recordingInput('b'));
    expect(first.state).toBe('RUNNING');
    expect(second.state).toBe('QUEUED');
    expect(queue.position(first.id)).toBeUndefined();
    expect(queue.position(second.id)).toBe(1);
    expect(calls).toHaveLength(1);
  });

  it('numbers waiting jobs from 1 and moves them up when a job ends', async () => {
    const { queue, calls } = setup();
    queue.add(recordingInput('a'));
    const b = queue.add(recordingInput('b'));
    const c = queue.add(recordingInput('c'));
    expect([queue.position(b.id), queue.position(c.id)]).toEqual([1, 2]);
    calls[0]?.resolve(sheet);
    await flush();
    expect(queue.get(b.id)?.state).toBe('RUNNING');
    expect(queue.position(c.id)).toBe(1);
  });

  it('shows updates of step, fraction and pages', () => {
    const { queue, calls } = setup();
    const job = queue.add(recordingInput('a'));
    calls[0]?.onUpdate({ step: 'notes', fraction: 0.5 });
    expect(queue.get(job.id)).toMatchObject({ step: 'notes', fraction: 0.5 });
    calls[0]?.onUpdate({ step: 'reading', fraction: 0.25, pages: 3 });
    expect(queue.get(job.id)).toMatchObject({ step: 'reading', fraction: 0.25, pages: 3 });
  });

  it('ends a sheet job as DONE with the result, and removes the uploads at once', async () => {
    const { queue, calls, removed } = setup();
    const job = queue.add({ kind: 'sheet', files: [file('p1'), file('p2')] });
    calls[0]?.resolve(sheet);
    await flush();
    expect(queue.get(job.id)).toMatchObject({ state: 'DONE', result: sheet });
    expect(queue.get(job.id)?.endedAt).toBeTypeOf('number');
    expect(removed).toEqual(['id-p1', 'id-p2']);
  });

  it('stores the backing of a recording as a file', async () => {
    const { queue, calls, files, removed } = setup();
    const job = queue.add(recordingInput('a'));
    calls[0]?.resolve(recording);
    await flush();
    expect(files.addBytes).toHaveBeenCalledWith('backing.wav', recording.backing);
    expect(queue.get(job.id)).toMatchObject({
      state: 'DONE',
      result: { kind: 'recording', notes: recording.notes, beats: recording.beats, backingFile: 'backing-0' },
    });
    expect(queue.get(job.id)?.result).not.toHaveProperty('backing');
    expect(removed).toEqual(['id-a']);
  });

  it('fails the job with the reason of an EngineError, and with "failed" for anything else', async () => {
    const { queue, calls, removed } = setup();
    const a = queue.add(recordingInput('a'));
    const b = queue.add(recordingInput('b'));
    calls[0]?.reject(new EngineError('no-beat'));
    await flush();
    expect(queue.get(a.id)).toMatchObject({ state: 'FAILED', failure: 'no-beat' });
    expect(removed).toEqual(['id-a']);
    calls[1]?.reject(new TypeError('boom'));
    await flush();
    expect(queue.get(b.id)).toMatchObject({ state: 'FAILED', failure: 'failed' });
    expect(removed).toEqual(['id-a', 'id-b']);
  });

  it('fails the job when the backing can not be stored', async () => {
    const { queue, calls, files } = setup();
    vi.mocked(files.addBytes).mockRejectedValueOnce(new Error('disk full'));
    const job = queue.add(recordingInput('a'));
    calls[0]?.resolve(recording);
    await flush();
    expect(queue.get(job.id)).toMatchObject({ state: 'FAILED', failure: 'failed' });
  });

  it('counts only waiting jobs against maxQueue', () => {
    const { queue } = setup({ maxQueue: 2 });
    queue.add(recordingInput('a'));
    queue.add(recordingInput('b'));
    queue.add(recordingInput('c'));
    expect(() => queue.add(recordingInput('d'))).toThrow(QueueFull);
  });

  it('accepts a job again once there is room', async () => {
    const { queue, calls } = setup({ maxQueue: 1 });
    queue.add(recordingInput('a'));
    queue.add(recordingInput('b'));
    expect(() => queue.add(recordingInput('c'))).toThrow(QueueFull);
    calls[0]?.resolve(sheet);
    await flush();
    expect(queue.add(recordingInput('c')).state).toBe('QUEUED');
  });

  it('cancels a waiting job without running it, and removes the uploads of it', async () => {
    const { queue, calls, removed } = setup();
    queue.add(recordingInput('a'));
    const b = queue.add(recordingInput('b'));
    expect(queue.cancel(b.id)?.state).toBe('CANCELLED');
    expect(queue.position(b.id)).toBeUndefined();
    expect(removed).toEqual(['id-b']);
    calls[0]?.resolve(sheet);
    await flush();
    expect(calls).toHaveLength(1);
    expect(queue.get(b.id)?.state).toBe('CANCELLED');
  });

  it('aborts the job that runs when it is cancelled, and starts the next once the aborted run has settled', async () => {
    const { queue, calls, removed } = setup();
    const a = queue.add(recordingInput('a'));
    const b = queue.add(recordingInput('b'));
    expect(queue.cancel(a.id)?.state).toBe('CANCELLED');
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(removed).toEqual(['id-a']);
    await flush();
    expect(queue.get(b.id)?.state).toBe('RUNNING');
    expect(calls).toHaveLength(2);
    // The rejection of the aborted run changes nothing.
    expect(queue.get(a.id)?.state).toBe('CANCELLED');
    expect(queue.get(a.id)?.failure).toBeUndefined();
  });

  /** A run that ignores the signal and settles only when the test settles it, as a thread inside native code does. */
  function stubbornRun() {
    const settles: (() => void)[] = [];
    const run: Run = (_input, _onUpdate, _signal) =>
      new Promise<JobResult>((_, reject) => settles.push(() => reject(new Error('ended'))));
    return { run, settles };
  }

  it('keeps the next job waiting at position 1 until the cancelled run has settled', async () => {
    const { run, settles } = stubbornRun();
    const queue = createQueue({ run, files: fakeFiles().files, maxQueue: 3, keepMinutes: 10 });
    const a = queue.add(recordingInput('a'));
    const b = queue.add(recordingInput('b'));
    expect(queue.cancel(a.id)?.state).toBe('CANCELLED');
    await flush();
    expect(queue.get(b.id)?.state).toBe('QUEUED');
    expect(queue.position(b.id)).toBe(1);
    expect(settles).toHaveLength(1);
    settles[0]?.();
    await flush();
    expect(queue.get(b.id)?.state).toBe('RUNNING');
    expect(settles).toHaveLength(2);
  });

  it('does not close before the run of a cancelled job has settled', async () => {
    const { run, settles } = stubbornRun();
    const queue = createQueue({ run, files: fakeFiles().files, maxQueue: 3, keepMinutes: 10 });
    const a = queue.add(recordingInput('a'));
    queue.add(recordingInput('b'));
    queue.cancel(a.id);
    let closed = false;
    const closing = queue.close().then(() => {
      closed = true;
    });
    await flush();
    expect(closed).toBe(false);
    settles[0]?.();
    await closing;
    expect(closed).toBe(true);
    expect(settles).toHaveLength(1);
  });

  it('ignores a result that arrives after the job was cancelled', async () => {
    const { queue, calls, files } = setup();
    const a = queue.add(recordingInput('a'));
    queue.cancel(a.id);
    calls[0]?.resolve(recording);
    await flush();
    expect(queue.get(a.id)?.state).toBe('CANCELLED');
    expect(files.addBytes).not.toHaveBeenCalled();
  });

  it('removes the backing again when the job is cancelled while it is stored', async () => {
    const { queue, calls, files, removed } = setup();
    let finish: (stored: StoredFile) => void = () => {};
    vi.mocked(files.addBytes).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const job = queue.add(recordingInput('a'));
    calls[0]?.resolve(recording);
    await flush();
    queue.cancel(job.id);
    finish({ id: 'late', name: 'backing.wav', bytes: 3, path: '/nowhere/late' });
    await flush();
    expect(queue.get(job.id)?.state).toBe('CANCELLED');
    expect(removed).toContain('late');
  });

  it('leaves an ended job as it is when it is cancelled', async () => {
    const { queue, calls } = setup();
    const job = queue.add(recordingInput('a'));
    calls[0]?.resolve(sheet);
    await flush();
    expect(queue.cancel(job.id)?.state).toBe('DONE');
    expect(queue.cancel('nothing')).toBeUndefined();
  });

  it('removes the job and the backing after keepMinutes', async () => {
    const { queue, calls, removed } = setup({ keepMinutes: 10 });
    const job = queue.add(recordingInput('a'));
    calls[0]?.resolve(recording);
    await flush();
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(queue.get(job.id)).toBeDefined();
    expect(removed).toEqual(['id-a']);
    await vi.advanceTimersByTimeAsync(1);
    expect(queue.get(job.id)).toBeUndefined();
    expect(removed).toEqual(['id-a', 'backing-0']);
  });

  it('does not keep the process alive with the timer that deletes an ended job', async () => {
    const { queue, calls } = setup();
    const unref = vi.fn();
    const fake = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((...args: Parameters<typeof setTimeout>) => {
      const timer = fake(...args);
      timer.unref = () => {
        unref();
        return timer;
      };
      return timer;
    }) as typeof setTimeout);
    const job = queue.add(recordingInput('a'));
    calls[0]?.resolve(sheet);
    await flush();
    expect(queue.get(job.id)?.state).toBe('DONE');
    expect(unref).toHaveBeenCalled();
  });

  it('removes failed and cancelled jobs after keepMinutes too', async () => {
    const { queue, calls } = setup({ keepMinutes: 1 });
    const a = queue.add(recordingInput('a'));
    const b = queue.add(recordingInput('b'));
    queue.cancel(b.id);
    calls[0]?.reject(new EngineError('no-melody'));
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(queue.get(a.id)).toBeUndefined();
    expect(queue.get(b.id)).toBeUndefined();
  });

  describe('the log', () => {
    it('has one line when a job starts and one when it ends, with the kind and the sizes and no file names', async () => {
      const lines = captureLog();
      const { queue, calls } = setup();
      const job = queue.add({ kind: 'sheet', files: [file('secret-name.pdf'), file('other.pdf')] });
      calls[0]?.resolve(sheet);
      await flush();
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain(`Job ${job.id} started: sheet music, 2 files of 2 bytes.`);
      expect(lines[1]).toMatch(new RegExp(`Job ${job.id} ended: DONE after \\d+\\.\\d s\\.$`));
      expect(lines.join('\n')).not.toContain('secret-name');
    });

    it('has the cause of a failure that is a fault of the server, and no cause for a fault of the file', async () => {
      const lines = captureLog();
      const { queue, calls } = setup();
      const a = queue.add(recordingInput('a'));
      const b = queue.add(recordingInput('b'));
      const c = queue.add(recordingInput('c'));
      calls[0]?.reject(new EngineError('failed', 'ffmpeg is not installed'));
      await flush();
      calls[1]?.reject(new EngineError('unsupported', 'what ffprobe read in the file'));
      await flush();
      calls[2]?.reject(new SyntaxError('Unexpected token: SECRET-FROM-UPLOAD'));
      await flush();
      const ended = (id: string) => lines.find((line) => line.includes(`Job ${id} ended`)) ?? '';
      expect(ended(a.id)).toContain('ended: FAILED (failed) after');
      expect(ended(a.id)).toContain('ffmpeg is not installed');
      expect(ended(b.id)).toContain('ended: FAILED (unsupported) after');
      expect(lines.join('\n')).not.toContain('what ffprobe read');
      expect(ended(c.id)).toContain('SyntaxError: an unexpected error');
      expect(lines.join('\n')).not.toContain('SECRET');
    });

    it('has one line for a job that is cancelled while it waits', () => {
      const lines = captureLog();
      const { queue } = setup();
      queue.add(recordingInput('a'));
      const b = queue.add(recordingInput('b'));
      queue.cancel(b.id);
      expect(lines.filter((line) => line.includes(b.id))).toEqual([
        expect.stringContaining(`Job ${b.id} ended: CANCELLED while it waited.`),
      ]);
    });
  });

  describe('the time limit of a job', () => {
    it('fails a job that runs longer than the limit, aborts the run and starts the next job once the run has settled', async () => {
      const lines = captureLog();
      const { run, settles } = stubbornRun();
      const signals: AbortSignal[] = [];
      const watched: Run = (input, onUpdate, signal) => {
        signals.push(signal);
        return run(input, onUpdate, signal);
      };
      const { files, removed } = fakeFiles();
      const queue = createQueue({ run: watched, files, maxQueue: 3, keepMinutes: 10, maxJobMinutes: 2 });
      const a = queue.add(recordingInput('a'));
      const b = queue.add(recordingInput('b'));

      await vi.advanceTimersByTimeAsync(2 * 60_000 - 1);
      expect(queue.get(a.id)?.state).toBe('RUNNING');
      expect(signals[0]?.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      expect(queue.get(a.id)).toMatchObject({ state: 'FAILED', failure: 'failed' });
      expect(signals[0]?.aborted).toBe(true);
      expect(removed).toEqual(['id-a']);
      expect(lines.filter((line) => line.includes(a.id) && line.includes('2 minutes'))).toHaveLength(1);
      // The run has not settled yet, so the next job waits.
      expect(queue.get(b.id)?.state).toBe('QUEUED');

      settles[0]?.();
      await flush();
      expect(queue.get(b.id)?.state).toBe('RUNNING');
      expect(queue.get(a.id)).toMatchObject({ state: 'FAILED', failure: 'failed' });
    });

    it('gives each job the whole limit, and clears the timer of a job that ends in time', async () => {
      const { queue, calls } = setup({ maxJobMinutes: 2 });
      const a = queue.add(recordingInput('a'));
      const b = queue.add(recordingInput('b'));
      await vi.advanceTimersByTimeAsync(60_000);
      calls[0]?.resolve(sheet);
      await flush();
      expect(queue.get(a.id)?.state).toBe('DONE');

      await vi.advanceTimersByTimeAsync(2 * 60_000 - 1);
      expect(queue.get(b.id)?.state).toBe('RUNNING');
      await vi.advanceTimersByTimeAsync(1);
      expect(queue.get(b.id)).toMatchObject({ state: 'FAILED', failure: 'failed' });
      expect(queue.get(a.id)?.state).toBe('DONE');
    });

    it('leaves a job that was cancelled as CANCELLED when the limit passes', async () => {
      const { run, settles } = stubbornRun();
      const queue = createQueue({ run, files: fakeFiles().files, maxQueue: 3, keepMinutes: 10, maxJobMinutes: 1 });
      const a = queue.add(recordingInput('a'));
      queue.cancel(a.id);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(queue.get(a.id)?.state).toBe('CANCELLED');
      settles[0]?.();
      await flush();
    });
  });

  it('takes the time of the end from now()', async () => {
    const { run, calls } = fakeRun();
    const queue = createQueue({ run, files: fakeFiles().files, maxQueue: 1, keepMinutes: 1, now: () => 1234 });
    const job = queue.add(recordingInput('a'));
    calls[0]?.resolve(sheet);
    await flush();
    expect(queue.get(job.id)?.endedAt).toBe(1234);
  });

  describe('updates', () => {
    /** Collects the place in line of a waiting job each time it is yielded. */
    function followPlace(queue: ReturnType<typeof setup>['queue'], id: string) {
      const places: (number | undefined)[] = [];
      void (async () => {
        for await (const update of queue.updates(id)) {
          places.push(update.state === 'QUEUED' ? queue.position(id) : undefined);
        }
      })();
      return places;
    }

    it('yields a waiting job again when the job before it starts', async () => {
      const { queue, calls } = setup();
      queue.add(recordingInput('a'));
      queue.add(recordingInput('b'));
      const c = queue.add(recordingInput('c'));
      const places = followPlace(queue, c.id);
      await flush();
      calls[0]?.resolve(sheet);
      await flush();
      expect(places).toEqual([2, 1]);
    });

    it('yields a waiting job again when the job before it is cancelled, but not the jobs before that', async () => {
      const { queue } = setup();
      queue.add(recordingInput('a'));
      const b = queue.add(recordingInput('b'));
      const c = queue.add(recordingInput('c'));
      const before = followPlace(queue, b.id);
      const after = followPlace(queue, c.id);
      await flush();
      queue.cancel(b.id);
      await flush();
      expect(before).toEqual([1, undefined]);
      expect(after).toEqual([2, 1]);
    });

    it('yields each change and returns after the job ends', async () => {
      const { queue, calls } = setup();
      const job = queue.add(recordingInput('a'));
      const seen: Job[] = [];
      const done = (async () => {
        for await (const update of queue.updates(job.id)) seen.push(update);
      })();
      await flush();
      calls[0]?.onUpdate({ step: 'tools', fraction: 0 });
      await flush();
      calls[0]?.onUpdate({ step: 'tools', fraction: 1 });
      await flush();
      calls[0]?.resolve(sheet);
      await done;
      expect(seen.map((j) => [j.state, j.step, j.fraction])).toEqual([
        ['RUNNING', undefined, undefined],
        ['RUNNING', 'tools', 0],
        ['RUNNING', 'tools', 1],
        ['DONE', 'tools', 1],
      ]);
    });

    it('yields a waiting job as QUEUED and then as RUNNING', async () => {
      const { queue, calls } = setup();
      queue.add(recordingInput('a'));
      const b = queue.add(recordingInput('b'));
      const states: string[] = [];
      const done = (async () => {
        for await (const update of queue.updates(b.id)) states.push(update.state);
      })();
      await flush();
      calls[0]?.resolve(sheet);
      await flush();
      calls[1]?.resolve(sheet);
      await done;
      expect(states).toEqual(['QUEUED', 'RUNNING', 'DONE']);
    });

    it('yields once for a job that has ended', async () => {
      const { queue, calls } = setup();
      const job = queue.add(recordingInput('a'));
      calls[0]?.reject(new EngineError('no-beat'));
      await flush();
      const seen: Job[] = [];
      for await (const update of queue.updates(job.id)) seen.push(update);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.state).toBe('FAILED');
    });

    it('ends at once for an unknown ID', async () => {
      const { queue } = setup();
      expect(await queue.updates('nothing').next()).toEqual({ done: true, value: undefined });
    });

    it('ends when the job is cancelled', async () => {
      const { queue } = setup();
      const job = queue.add(recordingInput('a'));
      const states: string[] = [];
      const done = (async () => {
        for await (const update of queue.updates(job.id)) states.push(update.state);
      })();
      await flush();
      queue.cancel(job.id);
      await done;
      expect(states).toEqual(['RUNNING', 'CANCELLED']);
    });

    it('leaves no listener behind when the reader stops early, even while it waits', async () => {
      const { queue, calls } = setup();
      const job = queue.add(recordingInput('a'));
      // Readers are kept as functions in sets; count those that are added and not removed.
      let net = 0;
      const add = Set.prototype.add;
      const remove = Set.prototype.delete;
      vi.spyOn(Set.prototype, 'add').mockImplementation(function (this: Set<unknown>, value) {
        if (typeof value === 'function') net++;
        return add.call(this, value);
      });
      vi.spyOn(Set.prototype, 'delete').mockImplementation(function (this: Set<unknown>, value) {
        if (typeof value === 'function' && this.has(value)) net--;
        return remove.call(this, value);
      });
      const readers = () => net;
      const iterator = queue.updates(job.id);
      await iterator.next();
      const waiting = iterator.next();
      expect(await iterator.return?.()).toEqual({ done: true, value: undefined });
      expect(await waiting).toEqual({ done: true, value: undefined });
      calls[0]?.onUpdate({ step: 'tools', fraction: 0 });
      expect(await iterator.next()).toEqual({ done: true, value: undefined });
      expect(readers()).toBe(0);
    });
  });

  describe('close', () => {
    it('cancels what runs and what waits, removes the uploads of those jobs and clears every timer', async () => {
      const { queue, calls, removed } = setup();
      const done = queue.add(recordingInput('done'));
      calls[0]?.resolve(sheet);
      await flush();
      const running = queue.add(recordingInput('running'));
      const waiting = queue.add(recordingInput('waiting'));
      expect(vi.getTimerCount()).toBe(1);
      const closing = queue.close();
      await flush();
      await closing;
      expect(calls[1]?.signal.aborted).toBe(true);
      expect(calls).toHaveLength(2);
      expect(queue.get(running.id)?.state).toBe('CANCELLED');
      expect(queue.get(waiting.id)?.state).toBe('CANCELLED');
      expect(queue.get(done.id)?.state).toBe('DONE');
      expect(removed).toEqual(expect.arrayContaining(['id-running', 'id-waiting']));
      expect(vi.getTimerCount()).toBe(0);
    });

    it('waits until the run that was aborted has ended', async () => {
      const { run } = fakeRun();
      let ended = false;
      const slow: Run = async (input, onUpdate, signal) => {
        try {
          return await run(input, onUpdate, signal);
        } finally {
          await new Promise((resolve) => setTimeout(resolve, 50));
          ended = true;
        }
      };
      const queue = createQueue({ run: slow, files: fakeFiles().files, maxQueue: 1, keepMinutes: 1 });
      queue.add(recordingInput('a'));
      const closing = queue.close();
      await vi.advanceTimersByTimeAsync(50);
      await closing;
      expect(ended).toBe(true);
    });

    it('throws for new jobs and ends every reader', async () => {
      const { queue } = setup();
      const job = queue.add(recordingInput('a'));
      const reading = (async () => {
        for await (const _ of queue.updates(job.id)) {
          // Reads until the job ends.
        }
      })();
      await flush();
      await queue.close();
      await reading;
      expect(() => queue.add(recordingInput('b'))).toThrow('closed');
    });
  });
});
