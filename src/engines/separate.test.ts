import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tempDir } from '../test/tempDir.ts';
import { type Onnx, SCNET, separate } from './separate.ts';

/** The values in one channel of the spectrum of a segment, and the place of the voice among the sources. */
const PLANE = (SCNET.n / 2 + 1) * SCNET.frames;
const VOCALS = SCNET.sources.indexOf('vocals');

/**
 * A runtime with a session that gives the input spectrum back as the voice and silence as the other sources, so the
 * voice that comes out is the recording. It fails instead with `fail`.
 */
function fakeOnnx(fail = false) {
  const seen = { released: 0, runs: 0, created: [] as { bytes: number; options: unknown }[] };
  const session = {
    inputNames: ['mix_spec'],
    outputNames: ['stems_spec'],
    async run(feeds: Record<string, { data: Float32Array; dims: number[] }>) {
      if (fail) throw new Error('The model failed.');
      seen.runs++;
      const input = feeds.mix_spec;
      expect(input.dims).toEqual([1, 4, SCNET.n / 2 + 1, SCNET.frames]);
      const data = new Float32Array(SCNET.sources.length * 4 * PLANE);
      data.set(input.data, VOCALS * 4 * PLANE);
      return { stems_spec: { dims: [1, SCNET.sources.length * 4, SCNET.n / 2 + 1, SCNET.frames], data } };
    },
    async release() {
      seen.released++;
    },
  };
  const ort = {
    InferenceSession: {
      create: async (bytes: Uint8Array, options: unknown) => {
        seen.created.push({ bytes: bytes.byteLength, options });
        return session;
      },
    },
    Tensor: class {
      constructor(
        readonly type: string,
        readonly data: Float32Array,
        readonly dims: number[],
      ) {}
    },
  } as unknown as Onnx;
  return { ort, seen };
}

/** One second of a tone at 440 Hz, louder on the left. */
const second = () => {
  const left = new Float32Array(44100);
  const right = new Float32Array(44100);
  for (let i = 0; i < left.length; i++) {
    left[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 44100);
    right[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / 44100);
  }
  return { left, right };
};

let dir: string;
let model: string;
beforeAll(async () => {
  dir = await tempDir('separate-');
  model = join(dir, 'model.onnx');
  await writeFile(model, Buffer.alloc(1234));
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('separate', () => {
  it('gives the voice from the model file on the processor, reports up to 1 and releases the session', async () => {
    const { ort, seen } = fakeOnnx();
    const fractions: number[] = [];
    const audio = second();
    const vocals = await separate(audio, model, (f) => fractions.push(f), ort);
    expect(vocals.left).toHaveLength(44100);
    expect(vocals.right).toHaveLength(44100);
    for (const i of [1000, 22050, 43000]) {
      expect(vocals.left[i]).toBeCloseTo(audio.left[i], 3);
      expect(vocals.right[i]).toBeCloseTo(audio.right[i], 3);
    }
    expect(fractions.at(-1)).toBe(1);
    expect(seen.created).toEqual([
      { bytes: 1234, options: expect.objectContaining({ executionProviders: ['cpu'], enableCpuMemArena: false }) },
    ]);
    expect(seen.released).toBe(1);
  });

  it('releases the session when the model fails', async () => {
    const { ort, seen } = fakeOnnx(true);
    await expect(separate(second(), model, () => {}, ort)).rejects.toThrow('The model failed.');
    expect(seen.released).toBe(1);
  });

  it('reports the segments finished, stops between segments when the progress throws, and releases the session', async () => {
    const { ort, seen } = fakeOnnx();
    const long = second();
    const audio = { left: new Float32Array(44100 * 30), right: new Float32Array(44100 * 30) };
    for (let s = 0; s < 30; s++) {
      audio.left.set(long.left, s * 44100);
      audio.right.set(long.right, s * 44100);
    }
    const stop = new Error('Cancelled.');
    const fractions: number[] = [];
    const failAfterOne = (fraction: number) => {
      fractions.push(fraction);
      if (fraction > 0) throw stop;
    };
    await expect(separate(audio, model, failAfterOne, ort)).rejects.toBe(stop);
    expect(fractions[0]).toBe(0);
    expect(fractions[1]).toBeGreaterThan(0);
    expect(fractions[1]).toBeLessThan(1);
    expect(seen.runs).toBe(1);
    expect(seen.released).toBe(1);
  });

  it('rejects without a session when the model file is missing', async () => {
    const { ort, seen } = fakeOnnx();
    await expect(separate(second(), join(dir, 'missing.onnx'), () => {}, ort)).rejects.toThrow();
    expect(seen.created).toEqual([]);
  });
});
