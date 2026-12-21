import { execFileSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Stereo } from '@claudiamatosa/fortissimo-core/audio/types';
import { AUDIO_MODELS } from '@claudiamatosa/fortissimo-core/engine/models';
import { EngineError, STEPS } from '@claudiamatosa/fortissimo-core/engine/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StoredFile } from '../files/fileStore.ts';
import { tempDir } from '../test/tempDir.ts';
import { modelPath } from './models.ts';
import type { PitchFrames } from './pitch.ts';
import { type RecordingParts, recordingEngine } from './recording.ts';
import type { EngineUpdate } from './types.ts';

const never = new AbortController().signal;
const SECONDS = 8;
/** Frames of Basic Pitch in a second. */
const PITCH_FPS = 22050 / 256;

const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url).pathname;
const stored = (path: string): StoredFile => ({ id: 'id', name: 'song.mp3', bytes: 1, path });

/** Sung notes of 0.4 s, one every half second, as Basic Pitch gives them. */
function sungFrames(count = 12): PitchFrames {
  const length = Math.ceil(SECONDS * PITCH_FPS);
  const frames = Array.from({ length }, () => new Array<number>(88).fill(0));
  const onsets = Array.from({ length }, () => new Array<number>(88).fill(0));
  const contours = Array.from({ length }, () => new Array<number>(264).fill(0));
  for (let note = 0; note < count; note++) {
    const key = 60 + (note % 5) - 21;
    const from = Math.round(note * 0.5 * PITCH_FPS);
    onsets[from][key] = 0.9;
    for (let f = from; f < from + Math.round(0.4 * PITCH_FPS); f++) frames[f][key] = 0.9;
  }
  return { frames, onsets, contours };
}

/** A Beat This! session that returns a beat every half second and a bar every four beats, or none. */
function beatSession(steady = true) {
  const seen = { created: 0, released: 0 };
  const session = {
    async run() {
      // The recording is shorter than one window, which starts 6 frames before the start.
      const beat = Float32Array.from({ length: 1500 }, (_, i) => (steady && (i - 6) % 25 === 0 ? 5 : -5));
      const downbeat = Float32Array.from({ length: 1500 }, (_, i) => (steady && (i - 6) % 100 === 0 ? 5 : -5));
      return { beat: { data: beat }, downbeat: { data: downbeat } };
    },
    async release() {
      seen.released++;
    },
  };
  const make = async () => {
    seen.created++;
    return { session, tensor: (data: Float32Array) => ({ data }) };
  };
  return { make, seen };
}

/**
 * Parts that stand for ffmpeg and the models, with a record of the calls made to them. With `decode: false`, the file
 * is decoded by ffmpeg.
 */
function fakeParts(options: { steady?: boolean; notes?: number; decode?: false } = {}) {
  const beats = beatSession(options.steady ?? true);
  const asked: string[] = [];
  const audio: Stereo = {
    left: new Float32Array(SECONDS * 44100).fill(0.5),
    right: new Float32Array(SECONDS * 44100).fill(0.25),
  };
  const parts: Partial<RecordingParts> = {
    ...(options.decode === false ? {} : { decode: async () => audio }),
    modelPath: async (model, _dir, _reason, onBytes) => {
      asked.push(model.url);
      onBytes?.(model.bytes);
      return `/models/${model.sha256}.onnx`;
    },
    separate: async (mix, modelFile, onFraction) => {
      asked.push(modelFile);
      onFraction(0.5);
      onFraction(1);
      const voice = () => new Float32Array(mix.left.length).fill(0.5);
      return { left: voice(), right: voice() };
    },
    pitchFrames: async (vocals, onFraction) => {
      asked.push(`pitch ${vocals.length}`);
      onFraction(1);
      return sungFrames(options.notes);
    },
    beatSession: async (modelFile) => {
      asked.push(modelFile);
      return beats.make();
    },
  };
  return { parts, asked, beats: beats.seen };
}

const reasonOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (error: unknown) => (error instanceof EngineError ? error.reason : error),
  );

function children(): string[] {
  try {
    return execFileSync('pgrep', ['-P', String(process.pid)], { encoding: 'utf8' })
      .trim()
      .split('\n');
  } catch {
    return [];
  }
}

let dir: string;
beforeAll(async () => {
  dir = await tempDir('recording-');
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('recordingEngine', () => {
  it('reports the steps in order, each from 0 to 1, and loads each model once', async () => {
    const { parts, asked } = fakeParts();
    const updates: EngineUpdate[] = [];
    await recordingEngine('/models', parts)(stored('/song.mp3'), (u) => updates.push(u), never);

    const steps = updates.map((u) => u.step);
    expect([...new Set(steps)]).toEqual([...STEPS]);
    expect(steps).toEqual([...steps].sort((a, b) => STEPS.indexOf(a as never) - STEPS.indexOf(b as never)));
    for (const step of STEPS) {
      const fractions = updates.filter((u) => u.step === step).map((u) => u.fraction);
      expect(fractions[0]).toBe(0);
      expect(fractions.at(-1)).toBe(1);
      expect(fractions).toEqual([...fractions].sort((a, b) => a - b));
    }
    const { separation, beats } = AUDIO_MODELS;
    expect(asked).toEqual([
      separation.url,
      beats.url,
      `/models/${separation.sha256}.onnx`,
      `pitch ${SECONDS * 44100}`,
      `/models/${beats.sha256}.onnx`,
    ]);
  });

  it('gives the notes, the beats and a backing WAV at 44.1 kHz in two channels, and releases the beat session', async () => {
    const { parts, beats } = fakeParts();
    const result = await recordingEngine('/models', parts)(stored('/song.mp3'), () => {}, never);

    expect(result.kind).toBe('recording');
    expect(result.notes).toHaveLength(12);
    expect(result.notes[1]).toMatchObject({ midi: 61 });
    expect(result.beats.bpm).toBeCloseTo(120);
    expect(result.beats.beatsPerBar).toBe(4);
    const header = new DataView(result.backing.buffer, result.backing.byteOffset);
    expect(String.fromCharCode(...result.backing.subarray(0, 4))).toBe('RIFF');
    expect(header.getUint16(22, true)).toBe(2);
    expect(header.getUint32(24, true)).toBe(44100);
    // The backing is the recording without the voice: 0.5 - 0.5 on the left, 0.25 - 0.5 on the right.
    expect(header.getInt16(44, true)).toBe(0);
    expect(header.getInt16(46, true)).toBe(Math.round(-0.25 * 32767));
    expect(beats).toEqual({ created: 1, released: 1 });
  });

  it("passes on the EngineError('no-beat') of beatGrid and releases the beat session", async () => {
    const { parts, beats } = fakeParts({ steady: false });
    expect(await reasonOf(recordingEngine('/models', parts)(stored('/song.mp3'), () => {}, never))).toBe('no-beat');
    expect(beats).toEqual({ created: 1, released: 1 });
  });

  it('fails with no-melody when fewer than 8 notes are sung, before the beat model loads', async () => {
    const { parts, beats } = fakeParts({ notes: 7 });
    expect(await reasonOf(recordingEngine('/models', parts)(stored('/song.mp3'), () => {}, never))).toBe('no-melody');
    expect(beats).toEqual({ created: 0, released: 0 });
  });

  it('fails with download when a model can not be downloaded', async () => {
    const { parts, asked } = fakeParts();
    const refused = async () => new Response(null, { status: 503 });
    parts.modelPath = (model, folder, reason, onBytes, signal) =>
      modelPath(model, folder, reason, onBytes, signal, refused);
    const engine = recordingEngine(join(dir, 'models'), parts);
    expect(await reasonOf(engine(stored('/song.mp3'), () => {}, never))).toBe('download');
    expect(asked).toEqual([]);
  });

  describe('with files people may send', () => {
    it.each(['empty.mp3', 'not-audio.mp3'])('fails %s as unsupported before any model loads', async (name) => {
      const { parts, asked } = fakeParts({ decode: false });
      const engine = recordingEngine('/models', parts);
      expect(await reasonOf(engine(stored(fixture(name)), () => {}, never))).toBe('unsupported');
      expect(asked).toEqual([]);
      expect(children()).toEqual([]);
    });

    it('fails a file cut off in the middle with the reason of what is left, and leaves nothing running', async () => {
      const cut = join(dir, 'cut.mp3');
      const whole = await readFile(fixture('tone.mp3'));
      await writeFile(cut, whole.subarray(0, whole.length / 2));
      // Half a second of one tone is not a melody.
      const { parts, beats } = fakeParts({ decode: false, notes: 0 });
      const engine = recordingEngine('/models', parts);
      expect(await reasonOf(engine(stored(cut), () => {}, never))).toBe('no-melody');
      expect(beats.created).toBe(beats.released);
      expect(children()).toEqual([]);
    });
  });

  it('rejects with the reason of a signal aborted already, before anything starts', async () => {
    const { parts, asked } = fakeParts({ decode: false });
    const controller = new AbortController();
    controller.abort(new Error('stop'));
    const engine = recordingEngine('/models', parts);
    await expect(engine(stored(fixture('tone.mp3')), () => {}, controller.signal)).rejects.toThrow('stop');
    expect(asked).toEqual([]);
  });

  describe('when the signal aborts', () => {
    const reason = new Error('cancelled');

    it('stops after the decoding, before any model is asked for', async () => {
      const { parts, asked } = fakeParts();
      const controller = new AbortController();
      parts.decode = async () => {
        controller.abort(reason);
        return { left: new Float32Array(1), right: new Float32Array(1) };
      };
      await expect(recordingEngine('/models', parts)(stored('/song.mp3'), () => {}, controller.signal)).rejects.toBe(
        reason,
      );
      expect(asked).toEqual([]);
    });

    it('stops after the models are found, before the voice is separated', async () => {
      const { parts, asked, beats } = fakeParts();
      const controller = new AbortController();
      const modelPath = parts.modelPath as RecordingParts['modelPath'];
      parts.modelPath = (...args) => {
        const found = modelPath(...args);
        controller.abort(reason);
        return found;
      };
      await expect(recordingEngine('/models', parts)(stored('/song.mp3'), () => {}, controller.signal)).rejects.toBe(
        reason,
      );
      expect(asked.some((entry) => entry.startsWith('/models/'))).toBe(false);
      expect(beats.created).toBe(0);
    });

    it('stops during the separation: Basic Pitch and Beat This! never start, and the reason is the signal', async () => {
      const { parts, asked, beats } = fakeParts();
      const controller = new AbortController();
      const separate = parts.separate as RecordingParts['separate'];
      parts.separate = async (mix, modelFile, onFraction) => {
        const voice = await separate(mix, modelFile, () => {});
        controller.abort(reason);
        onFraction(0.5);
        return voice;
      };
      await expect(recordingEngine('/models', parts)(stored('/song.mp3'), () => {}, controller.signal)).rejects.toBe(
        reason,
      );
      expect(asked.some((entry) => entry.startsWith('pitch'))).toBe(false);
      expect(beats).toEqual({ created: 0, released: 0 });
    });

    it('stops between the windows of Basic Pitch, without starting Beat This!', async () => {
      const { parts, beats } = fakeParts();
      const controller = new AbortController();
      let windows = 0;
      parts.pitchFrames = async (_vocals, onFraction) => {
        for (const fraction of [0.25, 0.5, 0.75, 1]) {
          windows++;
          if (fraction === 0.5) controller.abort(reason);
          onFraction(fraction);
        }
        return sungFrames();
      };
      await expect(recordingEngine('/models', parts)(stored('/song.mp3'), () => {}, controller.signal)).rejects.toBe(
        reason,
      );
      expect(windows).toBe(2);
      expect(beats).toEqual({ created: 0, released: 0 });
    });

    it('stops after the notes are found, before Beat This! starts', async () => {
      const { parts, beats } = fakeParts();
      const controller = new AbortController();
      const pitchFrames = parts.pitchFrames as RecordingParts['pitchFrames'];
      parts.pitchFrames = async (...args) => {
        const found = await pitchFrames(...args);
        controller.abort(reason);
        return found;
      };
      await expect(recordingEngine('/models', parts)(stored('/song.mp3'), () => {}, controller.signal)).rejects.toBe(
        reason,
      );
      expect(beats).toEqual({ created: 0, released: 0 });
    });
  });
});
