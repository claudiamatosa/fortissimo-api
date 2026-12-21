import { execFile, execFileSync } from 'node:child_process';
import { chmod, copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { EngineError } from '@claudiamatosa/fortissimo-core/engine/types';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLog } from '../test/log.ts';
import { tempDir } from '../test/tempDir.ts';
import { decode, FORMATS, framesFor, isRecordingFormat, knownDuration } from './decode.ts';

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
    // pgrep ends with 1 when there is no match.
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
  dir = await tempDir('decode-');
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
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

  it('rejects as too long a file with a stream that goes on past 10 minutes although the duration in the header is 1 second', async () => {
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

  describe('with files that name other files', () => {
    it('rejects an ffconcat file that names a real neighbour, and the neighbour is not decoded', async () => {
      await copyFile(fixture('tone.mp3'), join(dir, 'secret.mp3'));
      const list = join(dir, 'list.mp3');
      await writeFile(list, 'ffconcat version 1.0\nfile secret.mp3\n');
      expect(await reasonOf(decode(list, never))).toBe('unsupported');
      expect(children()).toEqual([]);
    });

    it('rejects an HLS playlist with a local segment', async () => {
      await copyFile(fixture('tone.mp3'), join(dir, 'segment.mp3'));
      const playlist = join(dir, 'playlist.mp3');
      await writeFile(
        playlist,
        '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXTINF:1.0,\nsegment.mp3\n#EXT-X-ENDLIST\n',
      );
      expect(await reasonOf(decode(playlist, never))).toBe('unsupported');
      expect(children()).toEqual([]);
    });

    it('rejects a text file that stands for an SDP session or a lavfi graph', async () => {
      const sdp = join(dir, 'session.sdp');
      await writeFile(sdp, 'v=0\no=- 0 0 IN IP4 127.0.0.1\ns=x\nc=IN IP4 127.0.0.1\nt=0 0\nm=audio 5004 RTP/AVP 0\n');
      const graph = join(dir, 'graph.mp3');
      await writeFile(graph, 'sine=frequency=440:duration=1');
      expect(await reasonOf(decode(sdp, never))).toBe('unsupported');
      expect(await reasonOf(decode(graph, never))).toBe('unsupported');
      expect(children()).toEqual([]);
    });
  });

  it.each([
    ['ffconcat', 'concat'],
    ['an HLS list', 'hls'],
    ['an HLS list as ffprobe names it', 'hls,applehttp'],
    ['a DASH list', 'dash'],
    ['lavfi', 'lavfi'],
    ['images', 'image2'],
    ['a text terminal', 'tty'],
    ['a part of a file', 'subfile'],
    ['a transport stream', 'mpegts'],
    ['a list that starts with a container', 'mp3,concat'],
    ['nothing', undefined],
  ])('does not count %s as a recording format', (_, name) => {
    expect(isRecordingFormat(name)).toBe(false);
  });

  it.each([
    'mp3',
    'wav',
    'flac',
    'ogg',
    'aac',
    'mov,mp4,m4a,3gp,3g2,mj2',
    'matroska,webm',
    'aiff',
    'caf',
    'asf',
    'amr',
  ])('counts %s as a recording format', (name) => {
    expect(isRecordingFormat(name)).toBe(true);
  });

  it('decodes each container that ffprobe names with a list, as the formats are given to ffmpeg', async () => {
    expect(FORMATS).toEqual(expect.arrayContaining(['mov', 'mp4', 'matroska', 'webm']));
    const m4a = join(dir, 'tone.m4a');
    await ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=8000:duration=1', '-c:a', 'aac', '-y', m4a);
    const mka = join(dir, 'tone.mka');
    await ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=8000:duration=1', '-y', mka);
    for (const path of [m4a, mka]) {
      const { left } = await decode(path, never);
      expect(left.length / 44100).toBeGreaterThan(0.9);
      expect(left.length / 44100).toBeLessThan(1.2);
    }
  });

  describe('the duration the file gives', () => {
    it.each([-5, 0, Number.NaN, Number.POSITIVE_INFINITY, 'N/A', undefined])('does not count %s as known', (value) => {
      expect(knownDuration(value)).toBeUndefined();
      expect(framesFor(knownDuration(value))).toBeGreaterThan(0);
    });

    it('counts a positive number of seconds, as text or a number, as known', () => {
      expect(knownDuration('1.5')).toBe(1.5);
      expect(knownDuration(2)).toBe(2);
    });

    it('makes room for a little more than the duration, and never for more than 10 minutes', () => {
      expect(framesFor(1)).toBeGreaterThan(44100);
      expect(framesFor(1)).toBeLessThan(3 * 44100);
      expect(framesFor(100_000)).toBe(600 * 44100);
    });
  });

  describe('a fault of the server, which is not a fault of the file', () => {
    const failure = (promise: Promise<unknown>) =>
      promise.then(
        () => undefined,
        (error: unknown) => error,
      );
    /** A program for FFPROBE_PATH or FFMPEG_PATH, written to the folder of the test. */
    async function program(name: string, text: string, mode: number) {
      const path = join(dir, name);
      await writeFile(path, text);
      await chmod(path, mode);
      return path;
    }
    let warn: ReturnType<typeof vi.spyOn>;
    let lines: string[];
    beforeEach(() => {
      warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      lines = captureLog();
    });
    afterEach(() => {
      delete process.env.FFPROBE_PATH;
      delete process.env.FFMPEG_PATH;
      vi.restoreAllMocks();
    });

    it('fails as failed, with the error as cause and one line in the log, for an upload that can not be opened (EACCES)', async () => {
      const locked = join(dir, 'locked.mp3');
      await copyFile(fixture('tone.mp3'), locked);
      await chmod(locked, 0o000);
      try {
        const error = await failure(decode(locked, never));
        expect(error).toBeInstanceOf(EngineError);
        expect(error).toMatchObject({ reason: 'failed', cause: { code: 'EACCES' } });
        expect(warn).not.toHaveBeenCalled();
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('EACCES');
        expect(children()).toEqual([]);
      } finally {
        await chmod(locked, 0o600);
      }
    });

    it('fails as unsupported, without a line in the log, for an upload that is not there, as sheet music fails as unreadable', async () => {
      expect(await reasonOf(decode(join(dir, 'gone.mp3'), never))).toBe('unsupported');
      expect(warn).not.toHaveBeenCalled();
      expect(lines).toEqual([]);
    });

    it('fails as failed for an ffprobe that can not be started (EACCES)', async () => {
      process.env.FFPROBE_PATH = await program('not-executable', '#!/bin/sh\n', 0o644);
      const error = await failure(decode(fixture('tone.mp3'), never));
      expect(error).toMatchObject({ reason: 'failed', cause: { code: 'EACCES' } });
    });

    it('fails as failed for an ffprobe that is ended by the system', async () => {
      process.env.FFPROBE_PATH = await program('killed-probe', '#!/bin/sh\nkill -9 $$\n', 0o755);
      expect(await reasonOf(decode(fixture('tone.mp3'), never))).toBe('failed');
    });

    it('fails as failed for an ffmpeg that can not be started (EACCES)', async () => {
      process.env.FFMPEG_PATH = await program('not-executable-either', '#!/bin/sh\n', 0o644);
      const error = await failure(decode(fixture('tone.mp3'), never));
      expect(error).toMatchObject({ reason: 'failed', cause: { code: 'EACCES' } });
      expect(children()).toEqual([]);
    });

    it('fails as failed for an ffmpeg that is ended by the system', async () => {
      process.env.FFMPEG_PATH = await program('killed-ffmpeg', '#!/bin/sh\nkill -9 $$\n', 0o755);
      expect(await reasonOf(decode(fixture('tone.mp3'), never))).toBe('failed');
      expect(children()).toEqual([]);
    });

    it('fails as failed for an ffprobe or an ffmpeg that is missing', async () => {
      process.env.FFPROBE_PATH = join(dir, 'no-such-ffprobe');
      expect(await reasonOf(decode(fixture('tone.mp3'), never))).toBe('failed');
      delete process.env.FFPROBE_PATH;
      process.env.FFMPEG_PATH = join(dir, 'no-such-ffmpeg');
      expect(await reasonOf(decode(fixture('tone.mp3'), never))).toBe('failed');
    });

    it('still fails as unsupported for an ffprobe that ends with an error code, as for a file that is not sound', async () => {
      process.env.FFPROBE_PATH = await program('failing-probe', '#!/bin/sh\nexit 1\n', 0o755);
      expect(await reasonOf(decode(fixture('tone.mp3'), never))).toBe('unsupported');
    });
  });

  it('gives ffprobe and ffmpeg one time limit between them', async () => {
    expect(await reasonOf(decode(fixture('tone.mp3'), never, 1))).toBe('unsupported');
    expect(children()).toEqual([]);
  });
});
