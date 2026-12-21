import { randomUUID } from 'node:crypto';
import { EngineError } from '@claudiamatosa/fortissimo-core/engine/types';
import type { EngineUpdate } from '../engines/types.ts';
import type { FileStore } from '../files/fileStore.ts';
import type { Job, JobInput, JobResult, JobState } from './types.ts';

/** Runs one job and resolves with the result; ends whatever ran it when the signal aborts. */
export type Run = (input: JobInput, onUpdate: (u: EngineUpdate) => void, signal: AbortSignal) => Promise<JobResult>;

export interface Queue {
  /** Throws QueueFull when `maxQueue` jobs are already waiting. */
  add(input: JobInput): Job;
  get(id: string): Job | undefined;
  /** 1 is next. Undefined unless the job is waiting. */
  position(id: string): number | undefined;
  cancel(id: string): Job | undefined;
  /** Every change of a job, as an async iterator that ends when the job does. */
  updates(id: string): AsyncIterableIterator<Job>;
  /** Cancels every job, waits until what ran has ended and clears every timer. */
  close(): Promise<void>;
}

export class QueueFull extends Error {
  constructor(maxQueue: number) {
    super(`${maxQueue} jobs are already waiting.`);
    this.name = 'QueueFull';
  }
}

const ENDED: JobState[] = ['DONE', 'FAILED', 'CANCELLED'];
const isEnded = (job: Job) => ENDED.includes(job.state);
const uploadIds = (input: JobInput) => (input.kind === 'recording' ? [input.file.id] : input.files.map((f) => f.id));

interface Options {
  run: Run;
  files: FileStore;
  /** How many jobs may wait, not counting the one that runs. */
  maxQueue: number;
  keepMinutes: number;
  now?: () => number;
}

export function createQueue({ run, files, maxQueue, keepMinutes, now = Date.now }: Options) {
  // A job is replaced, never changed, so that what an iterator yielded stays as it was.
  const jobs = new Map<string, Job>();
  const waiting: string[] = [];
  const listeners = new Map<string, Set<(job: Job) => void>>();
  const timers = new Set<NodeJS.Timeout>();
  let running: { id: string; controller: AbortController; settled: Promise<unknown> } | undefined;
  let closed = false;

  const forget = (ids: string[]) => {
    // A file that can't be removed is gone at the next start, which empties the folder.
    files.remove(ids).catch(() => {});
  };

  const change = (id: string, patch: Partial<Job>): Job | undefined => {
    const job = jobs.get(id);
    if (!job) return undefined;
    const next = { ...job, ...patch };
    jobs.set(id, next);
    for (const listener of [...(listeners.get(id) ?? [])]) listener(next);
    return next;
  };

  const end = (id: string, state: 'DONE' | 'FAILED' | 'CANCELLED', patch: Partial<Job> = {}) => {
    const job = jobs.get(id);
    if (!job) return;
    forget(uploadIds(job.input));
    change(id, { ...patch, state, endedAt: now() });
    const timer = setTimeout(() => {
      timers.delete(timer);
      const kept = jobs.get(id);
      if (kept?.result?.kind === 'recording') forget([kept.result.backingFile]);
      jobs.delete(id);
      listeners.delete(id);
    }, keepMinutes * 60_000);
    timers.add(timer);
  };

  // A run that throws instead of rejecting fails the job like any other.
  const startRun: Run = async (input, onUpdate, signal) => run(input, onUpdate, signal);

  const start = (id: string) => {
    const job = jobs.get(id);
    if (!job) return;
    const controller = new AbortController();
    change(id, { state: 'RUNNING' });
    const onUpdate = (u: EngineUpdate) => {
      if (jobs.get(id)?.state !== 'RUNNING') return;
      change(id, { step: u.step, fraction: u.fraction, ...(u.pages === undefined ? {} : { pages: u.pages }) });
    };
    const settled = startRun(job.input, onUpdate, controller.signal)
      .then(async (result) => {
        if (jobs.get(id)?.state !== 'RUNNING') return;
        if (result.kind === 'sheet') return end(id, 'DONE', { result });
        const { backing, ...rest } = result;
        const stored = await files.addBytes('backing.wav', backing);
        if (jobs.get(id)?.state !== 'RUNNING') return forget([stored.id]);
        end(id, 'DONE', { result: { ...rest, backingFile: stored.id } });
      })
      .catch((error: unknown) => {
        if (jobs.get(id)?.state !== 'RUNNING') return;
        end(id, 'FAILED', { failure: error instanceof EngineError ? error.reason : 'failed' });
      })
      .finally(() => {
        if (running?.id === id) running = undefined;
        next();
      });
    running = { id, controller, settled };
  };

  const next = () => {
    if (closed || running) return;
    const id = waiting.shift();
    if (id) start(id);
  };

  const cancelRunning = () => {
    if (!running) return;
    const { id, controller } = running;
    // The next job starts at once; the aborted run ends the thread on its own.
    running = undefined;
    end(id, 'CANCELLED');
    controller.abort(new Error('The job was cancelled.'));
  };

  return {
    add(input) {
      if (closed) throw new Error('The queue is closed.');
      if (running && waiting.length >= maxQueue) throw new QueueFull(maxQueue);
      const id = randomUUID();
      jobs.set(id, { id, state: 'QUEUED', input });
      waiting.push(id);
      next();
      return jobs.get(id) as Job;
    },

    get: (id) => jobs.get(id),

    position(id) {
      const index = waiting.indexOf(id);
      return index < 0 ? undefined : index + 1;
    },

    cancel(id) {
      const job = jobs.get(id);
      if (!job || isEnded(job)) return job;
      if (job.state === 'QUEUED') {
        waiting.splice(waiting.indexOf(id), 1);
        end(id, 'CANCELLED');
      } else {
        cancelRunning();
        next();
      }
      return jobs.get(id);
    },

    updates(id) {
      const first = jobs.get(id);
      const pending: Job[] = first ? [first] : [];
      let finished = !first;
      let wake: (() => void) | undefined;
      const listener = (job: Job) => {
        pending.push(job);
        wake?.();
      };
      const stop = () => {
        finished = true;
        pending.length = 0;
        listeners.get(id)?.delete(listener);
        wake?.();
      };
      if (first && !isEnded(first)) {
        const set = listeners.get(id) ?? new Set();
        set.add(listener);
        listeners.set(id, set);
      }
      const iterator: AsyncIterableIterator<Job> = {
        [Symbol.asyncIterator]: () => iterator,
        async next() {
          while (!pending.length && !finished) await new Promise<void>((resolve) => (wake = resolve));
          wake = undefined;
          const job = pending.shift();
          if (!job) return { done: true, value: undefined };
          if (isEnded(job)) stop();
          return { done: false, value: job };
        },
        async return() {
          stop();
          return { done: true, value: undefined };
        },
      };
      return iterator;
    },

    async close() {
      closed = true;
      const last = running;
      for (const id of waiting.splice(0)) end(id, 'CANCELLED');
      cancelRunning();
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      await last?.settled;
    },

    /** For tests: how many readers still wait for changes of a job. */
    listenerCount: (id: string) => listeners.get(id)?.size ?? 0,
  } satisfies Queue & { listenerCount(id: string): number };
}
