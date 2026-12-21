import { type ExecFileException, execFile, spawn } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { MAX_SECONDS } from '@claudiamatosa/fortissimo-core/audio/limits';
import { SAMPLE_RATE, type Stereo } from '@claudiamatosa/fortissimo-core/audio/types';
import { EngineError } from '@claudiamatosa/fortissimo-core/engine/types';
import { track } from './programs.ts';
import { codeOf, openError, serverFault } from './serverFault.ts';

/** Both programs together may run this long before the one running is ended. */
const TIME_LIMIT_MS = 120_000;
const MOST_FRAMES = MAX_SECONDS * SAMPLE_RATE;
/** Room made at first when the duration is not known: one minute. */
const UNKNOWN_FRAMES = 60 * SAMPLE_RATE;
/** Two channels of 32-bit floats. */
const FRAME_BYTES = 8;

const ffmpeg = () => process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = () => process.env.FFPROBE_PATH || 'ffprobe';

/**
 * The names of the demuxers that read a recording: containers of sound and nothing else. A demuxer that reads a list or
 * a script (`concat`, `hls`, `dash`, `lavfi`, `image2`, `subfile`, `sdp`, `tty`) opens other files named inside the
 * upload, and `-protocol_whitelist file` does not stop that, as it only limits what a protocol may reach. The names are
 * those that ffprobe gives as `format_name`, which for some containers is a list: `mov,mp4,m4a,3gp,3g2,mj2`.
 */
export const FORMATS = [
  'mp3',
  'wav',
  'flac',
  'ogg',
  'aac',
  'mov',
  'mp4',
  'm4a',
  '3gp',
  '3g2',
  'mj2',
  'matroska',
  'webm',
  'aiff',
  'caf',
  'asf',
  'amr',
  'amrwb',
];

/** Whether every name of a `format_name` of ffprobe is in the list of formats. */
export const isRecordingFormat = (formatName: unknown): boolean =>
  typeof formatName === 'string' && formatName.split(',').every((name) => FORMATS.includes(name));

/**
 * The input as the programs read it: a file on disk and nothing else, in one of the formats. The `file:` prefix keeps
 * a name such as `-y.mp3`, `concat:…` or `http://…` a name, the list of protocols keeps a playlist from opening
 * anything but files, and the list of formats keeps any other demuxer from being used by either program.
 */
const input = (path: string) => [
  '-protocol_whitelist',
  'file',
  '-format_whitelist',
  FORMATS.join(','),
  '-i',
  `file:${path}`,
];

/** A time limit shared by the programs of one decoding. */
const makeDeadline = (limit: number) => {
  const end = Date.now() + limit;
  return () => Math.max(0, end - Date.now());
};
type TimeLeft = ReturnType<typeof makeDeadline>;

/** The duration when it is a number of seconds above 0, and otherwise not known: it comes from the file, so it is not trusted. */
export const knownDuration = (value: unknown): number | undefined => {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
};

/** Frames to make room for: a little over the duration, or a minute when it is not known. */
export const framesFor = (duration: number | undefined): number =>
  duration === undefined
    ? UNKNOWN_FRAMES
    : Math.min(Math.ceil(duration * SAMPLE_RATE * 1.01) + SAMPLE_RATE, MOST_FRAMES);

/** A program that could not be started: it is missing, can't be run, or the system has no room for another process. */
const startError = (error: unknown, name: string) =>
  serverFault(error, codeOf(error) === 'ENOENT' ? `${name} is missing` : `${name} could not be started`);

/**
 * The duration in seconds, or undefined when the file does not give a usable one. Rejects for a file with no sound and
 * for a file that is not in one of the formats.
 */
function probe(path: string, signal: AbortSignal, timeLeft: TimeLeft): Promise<number | undefined> {
  const args = [
    '-v',
    'error',
    ...input(path),
    '-select_streams',
    'a:0',
    '-show_entries',
    'stream=index:format=format_name,duration',
  ];
  return new Promise<number | undefined>((resolveNow, rejectNow) => {
    // When the signal aborts, the callback of execFile runs as soon as ffprobe is sent SIGKILL, before ffprobe has
    // ended and been reaped. The promise settles on `close`, as in `stream`, so that no program is left when it settles.
    let closed = false;
    let outcome: (() => void) | undefined;
    const later =
      <T extends unknown[]>(end: (...args: T) => void) =>
      (...args: T) => {
        outcome = () => end(...args);
        // A program that did not start has nothing to close.
        if (closed || program.pid === undefined) outcome();
      };
    const resolve = later(resolveNow);
    const reject = later(rejectNow);
    const program = execFile(
      ffprobe(),
      [...args, '-of', 'json'],
      { timeout: Math.max(1, timeLeft()), killSignal: 'SIGKILL', signal, maxBuffer: 1 << 20 },
      (error, stdout, stderr) => {
        if (signal.aborted) return reject(signal.reason);
        if (error) {
          const { code, killed, signal: ending } = error as ExecFileException;
          // A program that did not start has a text code. One that ended with an error, which a file that is not
          // sound makes, has a number, and so does one that wrote too much, which is a fault of the file too.
          if (typeof code === 'string' && code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
            return reject(startError(error, 'ffprobe'));
          }
          // Ended by a signal that was not the time limit: by the system, for example for lack of memory.
          if (ending && !killed) return reject(serverFault(error, 'ffprobe was ended by the system'));
          return reject(new EngineError('unsupported', stderr.trim() || error.message));
        }
        let read: { streams?: unknown[]; format?: { duration?: string; format_name?: string } };
        try {
          read = JSON.parse(stdout);
        } catch {
          return reject(new EngineError('unsupported', 'ffprobe gave no description.'));
        }
        if (!read.streams?.length) return reject(new EngineError('unsupported', 'The file has no sound.'));
        if (!isRecordingFormat(read.format?.format_name)) {
          return reject(new EngineError('unsupported', 'The file is not a recording in a known format.'));
        }
        resolve(knownDuration(read.format?.duration));
      },
    );
    program.once('close', () => {
      closed = true;
      outcome?.();
    });
    track(program);
  });
}

/** ArrayBuffer.prototype.transfer of ES2024, which Node 24 has. */
type Transferable = ArrayBuffer & { transfer(byteLength: number): ArrayBuffer };

/** Gives back the memory past the end, without a copy where the engine can avoid one. */
const trimmed = (samples: Float32Array, frames: number) =>
  frames === samples.length ? samples : new Float32Array((samples.buffer as Transferable).transfer(frames * 4));

/** Decodes with ffmpeg as a stream, splitting the two channels as the bytes arrive, so the sound is never held twice. */
function stream(path: string, frames: number, signal: AbortSignal, timeLeft: TimeLeft): Promise<Stereo> {
  // Room is made before the program starts, so that a failure to make it leaves nothing running.
  let left = new Float32Array(frames);
  let right = new Float32Array(frames);
  const child = spawn(
    ffmpeg(),
    [
      '-nostdin',
      '-v',
      'error',
      ...input(path),
      '-vn',
      '-sn',
      '-dn',
      '-f',
      'f32le',
      '-ac',
      '2',
      '-ar',
      String(SAMPLE_RATE),
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  track(child);
  let count = 0;
  /** The bytes of a frame that is split between two chunks. */
  const rest = Buffer.alloc(FRAME_BYTES);
  let restBytes = 0;
  let errors = '';
  let failure: unknown;

  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (end: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      end();
    };
    const stop = (reason: unknown) => {
      if (failure !== undefined) return;
      failure = reason;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => stop(new EngineError('unsupported', 'Decoding took too long.')), timeLeft());
    const onAbort = () => stop(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });

    const room = (needed: number) => {
      if (needed <= left.length) return true;
      if (needed > MOST_FRAMES) {
        stop(new EngineError('too-long'));
        return false;
      }
      // The duration was not known or not true: more room, with a copy only now.
      const size = Math.min(MOST_FRAMES, Math.max(needed, left.length * 2, UNKNOWN_FRAMES));
      const grow = (old: Float32Array) => {
        const bigger = new Float32Array(size);
        bigger.set(old.subarray(0, count));
        return bigger;
      };
      left = grow(left);
      right = grow(right);
      return true;
    };

    child.stdout.on('data', (chunk: Buffer) => {
      if (failure !== undefined) return;
      let at = 0;
      if (restBytes > 0) {
        const taken = chunk.copy(rest, restBytes, 0, FRAME_BYTES - restBytes);
        restBytes += taken;
        at = taken;
        if (restBytes < FRAME_BYTES) return;
        if (!room(count + 1)) return;
        left[count] = rest.readFloatLE(0);
        right[count] = rest.readFloatLE(4);
        count++;
        restBytes = 0;
      }
      const whole = Math.floor((chunk.length - at) / FRAME_BYTES);
      if (!room(count + whole)) return;
      for (let i = 0; i < whole; i++, at += FRAME_BYTES) {
        left[count] = chunk.readFloatLE(at);
        right[count] = chunk.readFloatLE(at + 4);
        count++;
      }
      restBytes = chunk.copy(rest, 0, at);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (errors.length < 2000) errors += chunk.toString();
    });
    child.on('error', (error) => {
      // A program that did not start has nothing to close.
      if (child.pid === undefined) settle(() => reject(startError(error, 'ffmpeg')));
      else stop(serverFault(error, 'ffmpeg could not be read'));
    });
    child.on('close', (code) => {
      settle(() => {
        if (failure !== undefined) return reject(failure);
        // Ended by a signal that was not sent from here: by the system, for example for lack of memory.
        if (code === null) return reject(serverFault(new Error('ended by a signal'), 'ffmpeg was ended by the system'));
        if (code !== 0 || count === 0) return reject(new EngineError('unsupported', errors.trim() || undefined));
        resolve({ left: trimmed(left, count), right: trimmed(right, count) });
      });
    });
  });
}

/**
 * The recording at 44.1 kHz in stereo. Rejects with EngineError: 'unsupported' when ffmpeg can't read it, 'too-long'
 * over MAX_SECONDS, whatever duration the file holds; and with the reason of the signal when it aborts. ffprobe
 * and ffmpeg share one time limit, `limit` in milliseconds.
 */
export async function decode(path: string, signal: AbortSignal, limit = TIME_LIMIT_MS): Promise<Stereo> {
  signal.throwIfAborted();
  // An upload that the server can't open is a fault of the server, which ffprobe would report as a file it can't read.
  await access(path, constants.R_OK).catch((error: unknown) => {
    throw openError(error, 'unsupported');
  });
  signal.throwIfAborted();
  const timeLeft = makeDeadline(limit);
  const duration = await probe(path, signal, timeLeft);
  if (duration !== undefined && duration > MAX_SECONDS) throw new EngineError('too-long');
  return stream(path, framesFor(duration), signal, timeLeft);
}
