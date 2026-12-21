import { spawn } from 'node:child_process';
import { isMainThread } from 'node:worker_threads';
import { encodeWav } from '@claudiamatosa/fortissimo-core/audio/wav';
import { EngineError, type FailureReason, SHEET_STEPS, STEPS } from '@claudiamatosa/fortissimo-core/engine/types';
import { toMusicXml } from '@claudiamatosa/fortissimo-core/score/musicxml';
import { makeScore } from '@claudiamatosa/fortissimo-core/score/score';
import type { BeatGrid, SungNote } from '@claudiamatosa/fortissimo-core/score/types';
import type { StoredFile } from '../files/fileStore.ts';
import type { RecordingResult, SheetResult } from '../jobs/types.ts';
import { track } from './programs.ts';
import type { Engines } from './types.ts';

const REASONS: FailureReason[] = [
  'unsupported',
  'download',
  'no-melody',
  'no-music',
  'time-signature',
  'no-beat',
  'unreadable',
  'too-long',
  'sound',
  'reading-download',
  'too-large',
  'failed',
];

const SAMPLE_RATE = 44100;
const BEATS: BeatGrid = {
  beats: Array.from({ length: 32 }, (_, i) => i * 0.5),
  beatsPerBar: 4,
  bpm: 120,
};
const NOTES: SungNote[] = Array.from({ length: 16 }, (_, i) => ({
  start: i * 0.5,
  end: i * 0.5 + 0.5,
  midi: 64 + [0, 2, 4, 5, 7, 5, 4, 2][i % 8],
}));

/**
 * Starts a program that runs until it is ended, as ffmpeg does on a file that never ends, and waits like `slow`. The
 * program is ended when the signal aborts, as decode.ts does. `child-crash` then exits the thread, and `child-busy`
 * keeps the thread busy, so that the program is ended from outside.
 */
function withProgram(name: string, signal: AbortSignal): Promise<void> {
  const program = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  track(program);
  // Outside a worker thread there is nothing to end but the whole process, so these two only wait.
  if (name.startsWith('child-crash') && !isMainThread) process.exit(1);
  if (name.startsWith('child-busy') && !isMainThread) {
    // A loop that never ends, as a model can be inside native code: no message reaches the thread.
    while (Date.now() > 0) {}
  }
  return new Promise((_, reject) => {
    signal.addEventListener(
      'abort',
      () => {
        program.kill('SIGKILL');
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/**
 * What the name of a file makes a stand-in do: `fail-<reason>` rejects, `crash` exits a thread, `slow` waits, and
 * `child` starts a program (see `withProgram`), and `unexpected` throws an error that quotes the name.
 */
function react(name: string, signal: AbortSignal): Promise<void> | undefined {
  signal.throwIfAborted();
  const reason = name.startsWith('fail-') ? REASONS.find((r) => name.slice(5).startsWith(r)) : undefined;
  if (reason) throw new EngineError(reason);
  // Outside a worker thread there is nothing to end but the whole process, so nothing happens.
  if (name.startsWith('crash') && !isMainThread) process.exit(1);
  if (name.startsWith('slow')) {
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  }
  if (name.startsWith('child')) return withProgram(name, signal);
  // An error of a parser that quotes what it read, which the log must not hold.
  if (name.startsWith('unexpected')) throw new SyntaxError(`Unexpected token in ${name}`);
  return undefined;
}

function silence(): Uint8Array {
  const channel = new Float32Array(SAMPLE_RATE);
  return new Uint8Array(encodeWav(channel, channel, SAMPLE_RATE));
}

export const standInEngines: Engines = {
  async recording(file: StoredFile, onUpdate, signal): Promise<RecordingResult> {
    await react(file.name, signal);
    for (const step of STEPS) {
      onUpdate({ step, fraction: 0 });
      onUpdate({ step, fraction: 1 });
    }
    return { kind: 'recording', notes: NOTES, beats: BEATS, backing: silence() };
  },
  async sheet(files: StoredFile[], onUpdate, signal): Promise<SheetResult> {
    await react(files[0]?.name ?? '', signal);
    for (const step of SHEET_STEPS) {
      onUpdate({ step, fraction: 0, pages: 2 });
      onUpdate({ step, fraction: 1, pages: 2 });
    }
    const title = 'Stand-in piece';
    return {
      kind: 'sheet',
      musicXml: toMusicXml(makeScore(NOTES, BEATS, 'Intermediate'), title, 'Violin'),
      title,
      composer: 'Nobody',
      movements: [{ measure: 0 }, { measure: 8, title: 'II' }],
      hardToRead: false,
    };
  },
};
