import { readFile } from 'node:fs/promises';
import separateStems, { type Session } from '@audio/neural-separate';
import { SAMPLE_RATE, type Stereo } from '@claudiamatosa/fortissimo-core/audio/types';
import type { InferenceSession } from 'onnxruntime-node';
import { onnx, SESSION_OPTIONS } from './onnx.ts';

/** The parts of onnxruntime-node that SCNet uses, so that a test can give others. */
export type Onnx = Pick<typeof onnx, 'InferenceSession' | 'Tensor'>;

/**
 * SCNet small as the pinned file holds it: the network between the STFT and the iSTFT of SCNet, which
 * `@audio/neural-separate` runs on one 11 s segment at a time. These are the values of the `scnet` preset of that
 * package, given here so that the package reads the model from the bytes and never looks for a file or downloads one.
 */
export const SCNET = {
  modelType: 'complex',
  sources: ['drums', 'bass', 'other', 'vocals'],
  n: 4096,
  hop: 1024,
  window: 'ones',
  normalized: true,
  segment: 485_100,
  frames: 476,
} as const;

/**
 * A segment starts every half segment, so each sample is heard twice, in place of four times by default. Measured on
 * eight recordings, this takes half the time of four times and finds about the same notes.
 */
export const STEP = 0.5;

/** A session for `@audio/neural-separate` on onnxruntime-node. Releasing it is left to `separate`. */
function sessionOf(session: InferenceSession, ort: Onnx): Session {
  return {
    inputs: session.inputNames.map((name) => ({ name })),
    outputs: session.outputNames.map((name) => ({ name })),
    async run(feeds) {
      const tensors: Record<string, InstanceType<Onnx['Tensor']>> = {};
      for (const [name, { data, dims }] of Object.entries(feeds)) tensors[name] = new ort.Tensor('float32', data, dims);
      const results = await session.run(tensors);
      const out: Record<string, { data: Float32Array; dims: number[] }> = {};
      for (const [name, tensor] of Object.entries(results)) {
        out[name] = { data: tensor.data as Float32Array, dims: [...tensor.dims] };
      }
      return out;
    },
    free() {},
  };
}

/**
 * The voice of a recording, separated by SCNet small from the model file at `modelFile`, in stereo at 44.1 kHz. The
 * session is released when the separation ends, whether or not it succeeds. An error thrown by `onFraction` stops the
 * separation between segments.
 */
export async function separate(
  audio: Stereo,
  modelFile: string,
  onFraction: (fraction: number) => void,
  ort: Onnx = onnx,
): Promise<Stereo> {
  const model = await readFile(modelFile);
  let session: InferenceSession | undefined;
  try {
    const { stems } = await separateStems([audio.left, audio.right], {
      sampleRate: SAMPLE_RATE,
      model: { url: model, targets: [...SCNET.sources] },
      targets: ['vocals'],
      modelType: SCNET.modelType,
      n: SCNET.n,
      hop: SCNET.hop,
      window: SCNET.window,
      normalized: SCNET.normalized,
      segment: SCNET.segment,
      frames: SCNET.frames,
      step: STEP,
      // The package reports each segment just before it runs, so the segments finished are one fewer.
      progress: ({ chunk, totalChunks }) => onFraction((chunk - 1) / totalChunks),
      session: async (bytes) => {
        session = await ort.InferenceSession.create(bytes as Uint8Array, SESSION_OPTIONS);
        return sessionOf(session, ort);
      },
    });
    onFraction(1);
    const [left, right] = stems.vocals;
    return { left, right };
  } finally {
    await session?.release();
  }
}
