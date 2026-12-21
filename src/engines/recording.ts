import { SAMPLE_RATE, type Stereo } from '@claudiamatosa/fortissimo-core/audio/types';
import { encodeWav } from '@claudiamatosa/fortissimo-core/audio/wav';
import { backingOf } from '@claudiamatosa/fortissimo-core/engine/backing';
import type { BeatSession, MakeTensor } from '@claudiamatosa/fortissimo-core/engine/beatModel';
import { beatGrid } from '@claudiamatosa/fortissimo-core/engine/beats';
import { melodyFromPitch } from '@claudiamatosa/fortissimo-core/engine/melody';
import { AUDIO_MODELS } from '@claudiamatosa/fortissimo-core/engine/models';
import { toMono } from '@claudiamatosa/fortissimo-core/engine/signal';
import type { Step } from '@claudiamatosa/fortissimo-core/engine/types';
import type { SungNote } from '@claudiamatosa/fortissimo-core/score/types';
import type { RecordingResult } from '../jobs/types.ts';
import { decode } from './decode.ts';
import { modelPath } from './models.ts';
import { onnx, SESSION_OPTIONS } from './onnx.ts';
import { pitchFrames, pitchTools } from './pitch.ts';
import { separate } from './separate.ts';
import type { Engines } from './types.ts';

/** A Beat This! session, which is released as soon as the beats are found. */
export interface ReleasableBeatSession extends BeatSession {
  release(): Promise<void>;
}

/** The programs and models the engine runs, which tests replace. */
export interface RecordingParts {
  decode: typeof decode;
  modelPath: typeof modelPath;
  separate(audio: Stereo, modelFile: string, onFraction: (fraction: number) => void): Promise<Stereo>;
  pitchFrames: typeof pitchFrames;
  beatSession(modelFile: string): Promise<{ session: ReleasableBeatSession; tensor: MakeTensor }>;
}

async function beatSession(modelFile: string) {
  const session = await onnx.InferenceSession.create(modelFile, SESSION_OPTIONS);
  const tensor: MakeTensor = (data, dims) => new onnx.Tensor('float32', data, dims);
  return { session: session as unknown as ReleasableBeatSession, tensor };
}

const REAL_PARTS: RecordingParts = { decode, modelPath, separate, pitchFrames, beatSession };

/**
 * Makes notes, a beat grid and a backing from a recording: the voice is separated by HTDemucs, the notes are found in
 * it by Basic Pitch and the beats in the whole recording by Beat This!. `parts` replaces the programs and models.
 */
export function recordingEngine(modelsDir: string, parts: Partial<RecordingParts> = {}): Engines['recording'] {
  const use: RecordingParts = { ...REAL_PARTS, ...parts };

  return async (file, onUpdate, signal) => {
    const report = (step: Step, fraction: number) => onUpdate({ step, fraction });
    // A file that can't be read fails before any model is downloaded.
    const audio = await use.decode(file.path, signal);
    signal.throwIfAborted();

    report('tools', 0);
    const { separation, beats } = AUDIO_MODELS;
    const total = separation.bytes + beats.bytes;
    const separationFile = await use.modelPath(
      separation,
      modelsDir,
      'download',
      (n) => report('tools', n / total),
      signal,
    );
    const beatsFile = await use.modelPath(
      beats,
      modelsDir,
      'download',
      (n) => report('tools', (separation.bytes + n) / total),
      signal,
    );
    report('tools', 1);
    signal.throwIfAborted();

    // The models report their progress between windows, which is where a job that is cancelled can stop.
    const between = (step: Step) => (fraction: number) => {
      signal.throwIfAborted();
      report(step, fraction);
    };
    report('separate', 0);
    const { voice, backing } = await separateVoice(audio, separationFile, use, between('separate'));
    report('separate', 1);
    signal.throwIfAborted();

    report('notes', 0);
    const notes = await findNotes(voice, use, between('notes'));
    report('notes', 1);
    signal.throwIfAborted();

    report('score', 0);
    const { session, tensor } = await use.beatSession(beatsFile);
    let grid: RecordingResult['beats'];
    try {
      grid = await beatGrid(audio, session, tensor);
    } finally {
      await session.release();
    }
    report('score', 1);

    return { kind: 'recording', notes, beats: grid, backing };
  };
}

/**
 * The voice in mono, and the backing as a WAV file. Only these leave: the voice in stereo and the backing as floats are
 * dropped here, before the next model loads.
 */
async function separateVoice(
  audio: Stereo,
  modelFile: string,
  use: RecordingParts,
  onFraction: (fraction: number) => void,
): Promise<{ voice: Float32Array; backing: Uint8Array }> {
  const vocals = await use.separate(audio, modelFile, onFraction);
  const { left, right } = backingOf(audio, vocals);
  return { voice: toMono(vocals.left, vocals.right), backing: new Uint8Array(encodeWav(left, right, SAMPLE_RATE)) };
}

/** The melody, with the frames of Basic Pitch dropped once it is found. Fails with `no-melody`. */
async function findNotes(
  voice: Float32Array,
  use: RecordingParts,
  onFraction: (f: number) => void,
): Promise<SungNote[]> {
  const { frames, onsets, contours } = await use.pitchFrames(voice, onFraction);
  return melodyFromPitch(frames, onsets, contours, voice, pitchTools).melody;
}
