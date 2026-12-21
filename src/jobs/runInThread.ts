import { Worker } from 'node:worker_threads';
import {
  EngineError,
  type FailureReason,
  SHEET_STEPS,
  STEPS,
  type Step,
} from '@claudiamatosa/fortissimo-core/engine/types';
import type { BeatGrid, Movement, SungNote } from '@claudiamatosa/fortissimo-core/score/types';
import { endPrograms, newProgramList, type ProgramList } from '../engines/programs.ts';
import { switchOffTelemetry } from '../engines/telemetry.ts';
import type { EngineUpdate } from '../engines/types.ts';
import { describeError } from '../log.ts';
import type { Run } from './queue.ts';
import type { JobInput, JobResult } from './types.ts';

/** What the thread starts with. */
export interface WorkerData {
  engine: 'real' | 'stand-in';
  modelsDir: string;
  input: JobInput;
  /** The list in shared memory where the thread writes the process IDs of the programs it starts. */
  programs: ProgramList;
}

/** What the thread is sent: a cancel, which aborts the signal that the engines follow. */
export type ToWorker = { type: 'cancel' };

/**
 * What the thread sends. An error crosses as the reason of it, because a class does not cross a thread, and for a
 * fault of the server with the cause as text, for the log.
 */
export type FromWorker =
  | { type: 'update'; update: EngineUpdate }
  | { type: 'result'; result: JobResult }
  | { type: 'error'; reason: FailureReason; cause?: string };

/** Every reason, so that a reason that is added makes the build fail. */
const REASONS = {
  unsupported: true,
  download: true,
  'no-melody': true,
  'no-music': true,
  'time-signature': true,
  'no-beat': true,
  unreadable: true,
  'too-long': true,
  'not-practice': true,
  'newer-practice': true,
  sound: true,
  'reading-download': true,
  'too-large': true,
  closed: true,
  failed: true,
} satisfies Record<FailureReason, true>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isOptionalString = (value: unknown) => value === undefined || typeof value === 'string';

/** Built, this file is runInThread.js beside worker.js. Run from the sources, as tests may, both end in .ts. */
const workerFile = () => new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url);

const isStep = (value: unknown): value is Step => [...STEPS, ...SHEET_STEPS].includes(value as Step);

function readUpdate(value: unknown): EngineUpdate | undefined {
  if (!isRecord(value) || !isStep(value.step)) return undefined;
  const { step, fraction, pages } = value;
  if (typeof fraction !== 'number' || !Number.isFinite(fraction)) return undefined;
  if (pages === undefined) return { step, fraction };
  if (typeof pages !== 'number' || !Number.isInteger(pages)) return undefined;
  return { step, fraction, pages };
}

/** Copies only what a result of the kind of the input should hold, or gives undefined. */
function readResult(value: unknown, input: JobInput): JobResult | undefined {
  if (!isRecord(value) || value.kind !== input.kind) return undefined;
  if (value.kind === 'sheet') {
    const { musicXml, title, composer, movements, hardToRead } = value;
    if (typeof musicXml !== 'string' || !Array.isArray(movements) || typeof hardToRead !== 'boolean') return undefined;
    if (!isOptionalString(title) || !isOptionalString(composer)) return undefined;
    return {
      kind: 'sheet',
      musicXml,
      movements: movements as Movement[],
      hardToRead,
      ...(title === undefined ? {} : { title: title as string }),
      ...(composer === undefined ? {} : { composer: composer as string }),
    };
  }
  const { notes, beats, backing } = value;
  if (!Array.isArray(notes) || !isRecord(beats) || !Array.isArray(beats.beats)) return undefined;
  if (typeof beats.beatsPerBar !== 'number' || typeof beats.bpm !== 'number') return undefined;
  if (!(backing instanceof Uint8Array)) return undefined;
  const grid: BeatGrid = { beats: beats.beats as number[], beatsPerBar: beats.beatsPerBar, bpm: beats.bpm };
  return { kind: 'recording', notes: notes as SungNote[], beats: grid, backing };
}

/** How long a thread that is asked to stop has to end the programs it started before it is ended from outside. */
const STOP_MS = 500;

/**
 * Runs each job in a separate thread, and ends the thread with the job, which is what frees the models.
 *
 * A program that the thread started, such as ffmpeg, does not end with the thread. On an abort, the thread is first
 * asked to stop, so that the engines end the programs and wait for them; after `STOP_MS` it is ended either way. Once
 * the thread has ended, whatever way it ended (a result, an error, a crash, an abort), every program that is still in
 * the shared list of the job is ended from here.
 */
export function runInThread(engine: 'real' | 'stand-in', modelsDir: string): Run {
  // Only this thread can switch the telemetry of the models off for the threads it starts.
  if (engine === 'real') switchOffTelemetry();
  return (input, onUpdate, signal) =>
    new Promise<JobResult>((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      const programs = newProgramList();
      const data: WorkerData = { engine, modelsDir, input, programs };
      const worker = new Worker(workerFile(), { workerData: data });
      let ended = false;
      let stopTimer: NodeJS.Timeout | undefined;

      const finish = (settle: () => void) => {
        if (ended) return;
        ended = true;
        clearTimeout(stopTimer);
        signal.removeEventListener('abort', onAbort);
        // A job that was aborted ends with the reason of the abort, whatever the thread sent last.
        const outcome = signal.aborted ? () => reject(signal.reason) : settle;
        // The job ends once the thread has, so that two sets of models are never in memory together.
        const after = () => {
          endPrograms(programs);
          outcome();
        };
        worker.terminate().then(after, after);
      };
      /** The message of the error is the cause of the failure, which the queue logs for a fault of the server. */
      const fail = (reason: FailureReason, cause?: string) => finish(() => reject(new EngineError(reason, cause)));
      const onAbort = () => {
        worker.postMessage({ type: 'cancel' } satisfies ToWorker);
        stopTimer = setTimeout(() => finish(() => {}), STOP_MS);
      };
      signal.addEventListener('abort', onAbort, { once: true });

      worker.on('message', (message: unknown) => {
        if (ended || !isRecord(message)) return;
        if (message.type === 'update') {
          const update = readUpdate(message.update);
          if (update) onUpdate(update);
        } else if (message.type === 'result') {
          const result = readResult(message.result, input);
          if (result) finish(() => resolve(result));
          else fail('failed', 'The thread of the job sent a result that is not valid.');
        } else if (message.type === 'error') {
          const { reason, cause } = message;
          if (typeof reason !== 'string' || !Object.hasOwn(REASONS, reason)) {
            fail('failed', 'The thread of the job sent a failure reason that does not exist.');
          } else {
            fail(reason as FailureReason, typeof cause === 'string' ? cause : undefined);
          }
        }
      });
      worker.on('messageerror', () => fail('failed', 'A message of the thread of the job could not be read.'));
      // An exception outside a promise, or a thread that ran out of memory (ERR_WORKER_OUT_OF_MEMORY).
      worker.on('error', (error) => fail('failed', `The thread of the job ended with ${describeError(error)}`));
      worker.on('exit', (code) => fail('failed', `The thread of the job exited with code ${code} before a result.`));
    });
}
