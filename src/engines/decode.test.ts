import { execFile, execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { EngineError } from '@claudiamatosa/fortissimo-core/engine/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decode } from './decode.ts';

const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url).pathname;
const never = new AbortController().signal;
const run = promisify(execFile);

/** The processes this test process started that are still running. */
function children(): string[] {
  try {
    return execFileSync('pgrep', ['-P', String(process.pid)], { encoding: 'utf8' })
      .trim()
      .split('\n');
  } catch {
    // pgrep ends with 1 when it finds nothing.
    return [];
  }
}

const reasonOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (error: unknown) => (error instanceof EngineError ? error.reason : error),
  );

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(process.cwd(), '.tmp', 'decode-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const ffmpeg = (...args: string[]) => run('ffmpeg', ['-v', 'error', '-nostdin', ...args]);

describe('decode', () => {
  it.each(['tone.wav', 'tone.mp3'])('decodes %s to two channels of the same length at 44.1 kHz', async (name) => {
    const { left, right } = await decode(fixture(name), never);
    expect(left).toBeInstanceOf(Float32Array);
    expect(right.length).toBe(left.length);
    expect(left.length / 44100).toBeGreaterThan(0.99);
    expect(left.length / 44100).toBeLessThan(1.01);
    // The tone is an eighth of full scale, spread over the two channels, which are the same.
    expect(Math.max(...left.subarray(0, 4410))).toBeGreaterThan(0.05);
    expect(right.subarray(1000, 1100)).toEqual(left.subarray(1000, 1100));
    // The arrays hold no more than the samples.
    expect(left.buffer.byteLength).toBe(left.length * 4);
    expect(children()).toEqual([]);
  });

  it.each(['not-audio.mp3', 'empty.mp3'])('rejects %s as unsupported', async (name) => {
    expect(await reasonOf(decode(fixture(name), never))).toBe('unsupported');
    expect(children()).toEqual([]);
  });

  it('rejects a file with no sound in it as unsupported', async () => {
    const picture = join(dir, 'picture.mp3');
    await ffmpeg('-f', 'lavfi', '-i', 'color=c=black:s=16x16:d=1', '-f', 'mjpeg', '-y', picture);
    expect(await reasonOf(decode(picture, never))).toBe('unsupported');
  });

  it('rejects a file cut off in the header as unsupported', async () => {
    const cut = join(dir, 'cut-header.wav');
    await writeFile(cut, (await readFile(fixture('tone.wav'))).subarray(0, 30));
    expect(await reasonOf(decode(cut, never))).toBe('unsupported');
    expect(children()).toEqual([]);
  });

  it('decodes the part before the cut of a file cut off in the middle', async () => {
    const cut = join(dir, 'cut.mp3');
    const whole = await readFile(fixture('tone.mp3'));
    await writeFile(cut, whole.subarray(0, whole.length / 2));
    const { left } = await decode(cut, never);
    expect(left.length / 44100).toBeGreaterThan(0.2);
    expect(left.length / 44100).toBeLessThan(0.8);
    expect(children()).toEqual([]);
  });

  it('rejects a file longer than 10 minutes as too long', async () => {
    const long = join(dir, 'long.mp3');
    await ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=8000:cl=mono',
      '-t',
      '601',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '8k',
      '-y',
      long,
    );
    expect(await reasonOf(decode(long, never))).toBe('too-long');
    expect(children()).toEqual([]);
  });

  it('rejects as too long a file whose stream goes on past 10 minutes although the header says 1 second', async () => {
    // Two chained Ogg streams: the duration is read from the end, which is the second, short stream.
    const long = join(dir, 'long.ogg');
    const short = join(dir, 'short.ogg');
    await ffmpeg('-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '601', '-c:a', 'flac', '-f', 'ogg', '-y', long);
    await ffmpeg('-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '1', '-c:a', 'flac', '-f', 'ogg', '-y', short);
    const liar = join(dir, 'liar.ogg');
    await writeFile(liar, Buffer.concat([await readFile(long), await readFile(short)]));
    const { stdout } = await run('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'csv=p=0',
      liar,
    ]);
    expect(Number(stdout)).toBeLessThan(2);

    expect(await reasonOf(decode(liar, never))).toBe('too-long');
    expect(children()).toEqual([]);
  });

  it.each(['-y.mp3', 'concat:tone.wav|tone.wav', 'http:tone.mp3'])(
    'reads a file named %s as a file and nothing else',
    async (name) => {
      const path = join(dir, name);
      await copyFile(fixture('tone.mp3'), path);
      const { left } = await decode(path, never);
      expect(left.length / 44100).toBeCloseTo(1, 1);
    },
  );

  it('does not follow a name that is a protocol to anything but a file', async () => {
    expect(await reasonOf(decode('http://127.0.0.1:9/song.mp3', never))).toBe('unsupported');
    expect(await reasonOf(decode('concat:/dev/zero', never))).toBe('unsupported');
  });

  it('rejects at once with the reason of a signal aborted already', async () => {
    const controller = new AbortController();
    controller.abort(new Error('stop'));
    await expect(decode(fixture('tone.mp3'), controller.signal)).rejects.toThrow('stop');
    expect(children()).toEqual([]);
  });

  it('ends ffmpeg and rejects when the signal aborts during decoding', async () => {
    const long = join(dir, 'nine-minutes.mp3');
    await ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=8000:cl=mono',
      '-t',
      '540',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '8k',
      '-y',
      long,
    );
    const controller = new AbortController();
    const pending = decode(long, controller.signal).catch((e: unknown) => e);
    await new Promise((resolve) => setTimeout(resolve, 50));
    controller.abort(new Error('cancelled'));
    expect(await pending).toMatchObject({ message: 'cancelled' });
    expect(children()).toEqual([]);
  });
});
