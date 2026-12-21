import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { halveSampleRate } from '@claudiamatosa/fortissimo-core/engine/signal';
import { addPitchBendsToNoteEvents, BasicPitch, noteFramesToTime, outputToNotesPoly } from '@spotify/basic-pitch';
import * as tf from '@tensorflow/tfjs';
import '@tensorflow/tfjs-backend-wasm';

/** The functions of Basic Pitch that `melodyFromPitch` of core takes. */
export const pitchTools = { outputToNotesPoly, addPitchBendsToNoteEvents, noteFramesToTime };

export interface PitchFrames {
  frames: number[][];
  onsets: number[][];
  contours: number[][];
}

/** The model ships inside @spotify/basic-pitch and is read from there, never from the network. */
const modelFolder = () =>
  join(dirname(createRequire(import.meta.url).resolve('@spotify/basic-pitch/package.json')), 'model');

interface ModelJson {
  modelTopology: tf.io.ModelArtifacts['modelTopology'];
  weightsManifest: { paths: string[]; weights: tf.io.WeightsManifestEntry[] }[];
  format?: string;
  generatedBy?: string;
  convertedBy?: string;
}

async function loadModel(): Promise<tf.GraphModel> {
  const folder = modelFolder();
  const json = JSON.parse(await readFile(join(folder, 'model.json'), 'utf8')) as ModelJson;
  const shards = await Promise.all(
    json.weightsManifest.flatMap((group) => group.paths).map((path) => readFile(join(folder, path))),
  );
  const weightData = new Uint8Array(Buffer.concat(shards)).buffer;
  return tf.loadGraphModel(
    tf.io.fromMemory({
      modelTopology: json.modelTopology,
      weightSpecs: json.weightsManifest.flatMap((group) => group.weights),
      weightData,
      format: json.format,
      generatedBy: json.generatedBy,
      convertedBy: json.convertedBy,
    }),
  );
}

/** The backends of TensorFlow.js that Basic Pitch can run on here: the plain one exists to check the other. */
export type Backend = 'wasm' | 'cpu';

let patched: Promise<void> | undefined;

/**
 * Runs TensorFlow.js on WebAssembly, measured at 9 s for two minutes of voice against 106 s on plain TensorFlow.js,
 * with the same notes. The Fill kernel of the WebAssembly backend 3.21.0 fails when no type is given, as
 * `tf.signal.frame` does; the type is then found from the value, as the plain backend does.
 */
function useBackend(name: Backend): Promise<void> {
  patched ??= (async () => {
    const fill = tf.getKernel('Fill', 'wasm');
    if (!fill) throw new Error('The WebAssembly backend of TensorFlow.js has no Fill kernel.');
    tf.unregisterKernel('Fill', 'wasm');
    tf.registerKernel({
      ...fill,
      kernelFunc: (args) => {
        const { dtype, value } = args.attrs as { dtype?: tf.DataType; value: number | string };
        return fill.kernelFunc({ ...args, attrs: { ...args.attrs, dtype: dtype ?? tf.util.inferDtype(value) } });
      },
    });
  })();
  return patched.then(async () => {
    if (!(await tf.setBackend(name))) throw new Error(`The ${name} backend of TensorFlow.js did not start.`);
  });
}

/**
 * Basic Pitch on the vocals, in mono at 44.1 kHz: frames, onsets and contours. Every tensor and the model are freed
 * when it ends. It runs on WebAssembly; `backend` is for the test that compares it with the plain backend.
 */
export async function pitchFrames(
  vocals: Float32Array,
  onFraction: (fraction: number) => void,
  backend: Backend = 'wasm',
): Promise<PitchFrames> {
  await useBackend(backend);
  const model = await loadModel();
  const found: PitchFrames = { frames: [], onsets: [], contours: [] };
  const add = (list: number[][], rows: number[][]) => {
    for (const row of rows) list.push(row);
  };
  tf.engine().startScope();
  try {
    await new BasicPitch(Promise.resolve(model)).evaluateModel(
      halveSampleRate(vocals),
      (frames, onsets, contours) => {
        add(found.frames, frames);
        add(found.onsets, onsets);
        add(found.contours, contours);
      },
      onFraction,
    );
  } finally {
    tf.engine().endScope();
    model.dispose();
  }
  return found;
}
