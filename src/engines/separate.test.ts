import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tempDir } from '../test/tempDir.ts';
import { type Onnx, separate } from './separate.ts';

/** The samples in one window of HTDemucs, and the order of the four sources in the output. */
const WINDOW = 343_980;
const VOCALS = 3;

/** A runtime with a session that gives 0.25 for the voice and nothing for the other sources, or fails. */
function fakeOnnx(fail = false) {
  const seen = { released: 0, created: [] as { bytes: number; options: unknown }[] };
  const session = {
    inputNames: ['mix'],
    outputNames: ['sources'],
    async run() {
      if (fail) throw new Error('The model failed.');
      const data = new Float32Array(4 * 2 * WINDOW);
      data.fill(0.25, VOCALS * 2 * WINDOW);
      return { sources: { dims: [1, 4, 2, WINDOW], data } };
    },
    async release() {
      seen.released++;
    },
  };
  const ort = {
    InferenceSession: {
      create: async (bytes: ArrayBuffer, options: unknown) => {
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

const second = () => ({ left: new Float32Array(44100).fill(0.5), right: new Float32Array(44100).fill(0.5) });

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
    const vocals = await separate(second(), model, (f) => fractions.push(f), ort);
    expect(vocals.left).toHaveLength(44100);
    expect(vocals.right).toHaveLength(44100);
    expect(vocals.left[22050]).toBeCloseTo(0.25);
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

  it('rejects without a session when the model file is missing', async () => {
    const { ort, seen } = fakeOnnx();
    await expect(separate(second(), join(dir, 'missing.onnx'), () => {}, ort)).rejects.toThrow();
    expect(seen.created).toEqual([]);
  });
});
