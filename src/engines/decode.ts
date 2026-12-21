import { execFile, spawn } from 'node:child_process';
import { MAX_SECONDS } from '@claudiamatosa/fortissimo-core/audio/limits';
import { SAMPLE_RATE, type Stereo } from '@claudiamatosa/fortissimo-core/audio/types';
import { EngineError } from '@claudiamatosa/fortissimo-core/engine/types';

/** Each program may run this long before it is ended. */
const TIME_LIMIT_MS = 120_000;
const MOST_FRAMES = MAX_SECONDS * SAMPLE_RATE;
/** Room made at first when the duration is not known: one minute. */
const UNKNOWN_FRAMES = 60 * SAMPLE_RATE;
/** Two channels of 32-bit floats. */
const FRAME_BYTES = 8;

const ffmpeg = () => process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = () => process.env.FFPROBE_PATH || 'ffprobe';

/**
 * The input as the programs read it: a file on disk and nothing else. The `file:` prefix keeps a name such as `-y.mp3`,
 * `concat:…` or `http://…` a name, and the list of protocols keeps a playlist from opening anything but files.
 */
const input = (path: string) => ['-protocol_whitelist', 'file', '-i', `file:${path}`];

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

/** The duration in seconds, or undefined when the file does not give one. Refuses a file with no sound. */
function probe(path: string, signal: AbortSignal): Promise<number | undefined> {
  const args = [
    '-v',
    'error',
    ...input(path),
    '-select_streams',
    'a:0',
    '-show_entries',
    'stream=index:format=duration',
  ];
  return new Promise((resolve, reject) => {
    execFile(
      ffprobe(),
      [...args, '-of', 'json'],
      { timeout: TIME_LIMIT_MS, killSignal: 'SIGKILL', signal, maxBuffer: 1 << 20 },
      (error, stdout, stderr) => {
        if (signal.aborted) return reject(signal.reason);
        if (error && missing(error)) return reject(new EngineError('failed', 'ffprobe is missing.'));
        if (error) return reject(new EngineError('unsupported', stderr.trim() || error.message));
        let read: { streams?: unknown[]; format?: { duration?: string } };
        try {
          read = JSON.parse(stdout);
        } catch {
          return reject(new EngineError('unsupported', 'ffprobe gave no description.'));
        }
        if (!read.streams?.length) return reject(new EngineError('unsupported', 'The file has no sound.'));
        const duration = Number(read.format?.duration);
        resolve(Number.isFinite(duration) ? duration : undefined);
      },
    );
  });
}

/** ArrayBuffer.prototype.transfer of ES2024, which Node 24 has. */
type Transferable = ArrayBuffer & { transfer(byteLength: number): ArrayBuffer };

/** Gives back the memory past the end, without a copy where the engine can avoid one. */
const trimmed = (samples: Float32Array, frames: number) =>
  frames === samples.length ? samples : new Float32Array((samples.buffer as Transferable).transfer(frames * 4));

/** Decodes with ffmpeg as a stream, splitting the two channels as the bytes arrive, so the sound is never held twice. */
function stream(path: string, frames: number, signal: AbortSignal): Promise<Stereo> {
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
  let left = new Float32Array(frames);
  let right = new Float32Array(frames);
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
    const timer = setTimeout(() => stop(new EngineError('unsupported', 'Decoding took too long.')), TIME_LIMIT_MS);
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
      const reason = missing(error) ? new EngineError('failed', 'ffmpeg is missing.') : error;
      // A program that did not start has nothing to close.
      if (child.pid === undefined) settle(() => reject(reason));
      else stop(reason);
    });
    child.on('close', (code) => {
      settle(() => {
        if (failure !== undefined) return reject(failure);
        if (code !== 0 || count === 0) return reject(new EngineError('unsupported', errors.trim() || undefined));
        resolve({ left: trimmed(left, count), right: trimmed(right, count) });
      });
    });
  });
}

/**
 * The recording at 44.1 kHz in stereo. Rejects with EngineError: 'unsupported' when ffmpeg can't read it, 'too-long'
 * over MAX_SECONDS, whatever the file says about the duration; and with the reason of the signal when it aborts.
 */
export async function decode(path: string, signal: AbortSignal): Promise<Stereo> {
  signal.throwIfAborted();
  const duration = await probe(path, signal);
  if (duration !== undefined && duration > MAX_SECONDS) throw new EngineError('too-long');
  const frames = duration === undefined ? UNKNOWN_FRAMES : Math.ceil(duration * SAMPLE_RATE * 1.01) + SAMPLE_RATE;
  return stream(path, Math.min(frames, MOST_FRAMES), signal);
}
