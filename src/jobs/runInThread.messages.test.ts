import type { EventEmitter } from 'node:events';
import { EngineError } from '@claudiamatosa/fortissimo-core/engine/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoredFile } from '../files/fileStore.ts';
import { runInThread } from './runInThread.ts';
import type { JobInput } from './types.ts';

/** A thread that sends what the test emits, so that what it sends can be wrong. */
const fakes = vi.hoisted(() => ({ made: [] as unknown[] }));

vi.mock('node:worker_threads', async () => {
  const { EventEmitter } = await import('node:events');
  class Worker extends EventEmitter {
    terminate = vi.fn(async () => {});
    constructor() {
      super();
      fakes.made.push(this);
    }
  }
  return { Worker };
});

type Fake = EventEmitter & { terminate: ReturnType<typeof vi.fn> };
const thread = () => fakes.made.at(-1) as Fake;

const file: StoredFile = { id: 'a', name: 'a.mp3', bytes: 1, path: '/nowhere/a' };
const recording: JobInput = { kind: 'recording', file };
const sheet: JobInput = { kind: 'sheet', files: [file] };
const never = new AbortController().signal;
const ignore = () => {};

const goodRecording = {
  kind: 'recording',
  notes: [],
  beats: { beats: [0], beatsPerBar: 4, bpm: 120 },
  backing: new Uint8Array(4),
};

async function endsAs(input: JobInput, send: (thread: Fake) => void) {
  const pending = runInThread('stand-in', '/nowhere')(input, ignore, never).catch((e: unknown) => e);
  send(thread());
  const outcome = await pending;
  expect(thread().terminate).toHaveBeenCalledTimes(1);
  return outcome;
}

describe('runInThread, with messages that may be wrong', () => {
  beforeEach(() => {
    fakes.made.length = 0;
  });

  it('accepts a result of the kind of the job', async () => {
    const outcome = await endsAs(recording, (t) => t.emit('message', { type: 'result', result: goodRecording }));
    expect(outcome).toMatchObject({ kind: 'recording' });
  });

  it.each([
    ['nothing', undefined],
    ['text', 'done'],
    ['a sheet for a recording', { kind: 'sheet', musicXml: '<x/>', movements: [], hardToRead: false }],
    ['a recording without a backing', { ...goodRecording, backing: undefined }],
    ['a backing that is not bytes', { ...goodRecording, backing: [1, 2] }],
    ['notes that are not a list', { ...goodRecording, notes: {} }],
    ['a beat grid without beats', { ...goodRecording, beats: { beatsPerBar: 4, bpm: 120 } }],
  ])('ends as failed for a result that is %s', async (_name, result) => {
    const outcome = await endsAs(recording, (t) => t.emit('message', { type: 'result', result }));
    expect(outcome).toBeInstanceOf(EngineError);
    expect(outcome).toMatchObject({ reason: 'failed' });
  });

  it('ends as failed for a sheet without XML', async () => {
    const outcome = await endsAs(sheet, (t) =>
      t.emit('message', { type: 'result', result: { kind: 'sheet', movements: [], hardToRead: false } }),
    );
    expect(outcome).toMatchObject({ reason: 'failed' });
  });

  it('ends as failed for a reason that does not exist', async () => {
    const outcome = await endsAs(recording, (t) => t.emit('message', { type: 'error', reason: 'toString' }));
    expect(outcome).toMatchObject({ reason: 'failed' });
  });

  it('ends as failed for a reason of core that can not happen on a server', async () => {
    const outcome = await endsAs(recording, (t) => t.emit('message', { type: 'error', reason: 'closed' }));
    expect(outcome).toMatchObject({ reason: 'failed' });
  });

  it('rebuilds an EngineError from the reason', async () => {
    const outcome = await endsAs(recording, (t) => t.emit('message', { type: 'error', reason: 'too-long' }));
    expect(outcome).toBeInstanceOf(EngineError);
    expect(outcome).toMatchObject({ reason: 'too-long' });
  });

  it.each([
    ['an error event, as an exception outside a promise makes', (t: Fake) => t.emit('error', new Error('boom'))],
    ['a message that can not be read', (t: Fake) => t.emit('messageerror', new Error('bad'))],
    ['an exit without a result', (t: Fake) => t.emit('exit', 1)],
    ['an exit with code 0 and no result', (t: Fake) => t.emit('exit', 0)],
  ])('ends as failed and ends the thread on %s', async (_name, send) => {
    const outcome = await endsAs(recording, send);
    expect(outcome).toBeInstanceOf(EngineError);
    expect(outcome).toMatchObject({ reason: 'failed' });
  });

  it('keeps the name and the code of an error event as the cause, for the log', async () => {
    const error = Object.assign(new Error('Worker terminated due to reaching memory limit'), {
      code: 'ERR_WORKER_OUT_OF_MEMORY',
    });
    const outcome = await endsAs(recording, (t) => t.emit('error', error));
    expect(outcome).toMatchObject({ reason: 'failed', message: expect.stringContaining('ERR_WORKER_OUT_OF_MEMORY') });
    expect((outcome as Error).message).not.toContain('memory limit');
  });

  it('keeps the cause that the thread sends with a failure', async () => {
    const outcome = await endsAs(recording, (t) =>
      t.emit('message', { type: 'error', reason: 'download', cause: 'EngineError: HTTP 403' }),
    );
    expect(outcome).toMatchObject({ reason: 'download', message: 'EngineError: HTTP 403' });
  });

  it('ignores messages that are not messages, and updates that are not updates', async () => {
    const updates: unknown[] = [];
    const pending = runInThread('stand-in', '/nowhere')(recording, (u) => updates.push(u), never);
    const t = thread();
    t.emit('message', null);
    t.emit('message', 'text');
    t.emit('message', { type: 'update', update: { step: 'nonsense', fraction: 0 } });
    t.emit('message', { type: 'update', update: { step: 'notes', fraction: Number.NaN } });
    t.emit('message', { type: 'update', update: { step: 'notes', fraction: 0.5 } });
    t.emit('message', { type: 'result', result: goodRecording });
    await pending;
    expect(updates).toEqual([{ step: 'notes', fraction: 0.5 }]);
  });

  it('settles once, whatever comes after the first ending', async () => {
    const outcome = await endsAs(recording, (t) => {
      t.emit('message', { type: 'result', result: goodRecording });
      t.emit('error', new Error('late'));
      t.emit('exit', 1);
    });
    expect(outcome).toMatchObject({ kind: 'recording' });
  });
});
