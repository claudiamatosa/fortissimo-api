import { readFile } from 'node:fs/promises';
import type { Stereo } from '@claudiamatosa/fortissimo-core/audio/types';
import { DemucsProcessor } from 'demucs-web';
import { onnx, SESSION_OPTIONS } from './onnx.ts';

/** The parts of onnxruntime-node that HTDemucs uses, so that a test can give others. */
export type Onnx = Pick<typeof onnx, 'InferenceSession' | 'Tensor'>;

/** The bytes as an ArrayBuffer of their own, which a large file read from disk already is. */
const wholeBuffer = (bytes: Buffer): ArrayBuffer =>
  bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);

/**
 * The voice of a recording, separated by HTDemucs from the model file at `modelFile`, in stereo at 44.1 kHz. The
 * session is released when the separation ends, whether or not it succeeds.
 */
export async function separate(
  audio: Stereo,
  modelFile: string,
  onFraction: (fraction: number) => void,
  ort: Onnx = onnx,
): Promise<Stereo> {
  const demucs = new DemucsProcessor({
    ort,
    sessionOptions: SESSION_OPTIONS,
    // demucs-web counts one window fewer than it runs, and none for a recording shorter than one window.
    onProgress: ({ progress }: { progress: number }) => onFraction(Math.min(1, progress)),
  });
  try {
    // The model is read just before it is loaded, and nothing holds it once the session is made.
    await demucs.loadModel(wholeBuffer(await readFile(modelFile)));
    const { vocals } = await demucs.separate(audio.left, audio.right);
    return vocals;
  } finally {
    await demucs.session?.release();
    demucs.session = null;
  }
}
