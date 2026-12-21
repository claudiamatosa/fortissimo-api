import * as tf from '@tensorflow/tfjs';
import { describe, expect, it } from 'vitest';
import { pitchFrames } from './pitch.ts';

/** Two seconds of A4 at 44.1 kHz, as a voice could sing it. */
const tone = () => Float32Array.from({ length: 2 * 44100 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 44100));

describe('pitchFrames', () => {
  it('finds A4 in a tone, on WebAssembly, reports the fraction up to 1 and frees every tensor', async () => {
    const fractions: number[] = [];
    const { frames, onsets, contours } = await pitchFrames(tone(), (f) => fractions.push(f));
    const tensors = tf.memory().numTensors;

    expect(tf.getBackend()).toBe('wasm');
    // About 86 frames a second, of 88 keys from A0; the contours are three bins to a semitone.
    expect(frames.length).toBeGreaterThan(160);
    expect(onsets).toHaveLength(frames.length);
    expect(contours).toHaveLength(frames.length);
    expect(frames[0]).toHaveLength(88);
    expect(contours[0]).toHaveLength(264);
    expect(fractions.at(-1)).toBe(1);

    // The strongest key in the middle is A4, the 49th key from A0.
    const middle = frames[Math.floor(frames.length / 2)];
    expect(middle.indexOf(Math.max(...middle))).toBe(48);
    expect(tensors).toBe(0);
  });
});
