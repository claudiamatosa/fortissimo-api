import * as tf from '@tensorflow/tfjs';
import { describe, expect, it } from 'vitest';
import { pitchFrames } from './pitch.ts';

/** Two seconds of A4 at 44.1 kHz, as a voice could sing it. */
const tone = () => Float32Array.from({ length: 2 * 44100 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 44100));

describe('pitchFrames', () => {
  it('detects A4 in a tone, on WebAssembly, reports the fraction up to 1 and frees every tensor', async () => {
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

  it('stops when the progress callback throws, and frees every tensor', async () => {
    const stop = new Error('cancelled');
    await expect(
      pitchFrames(tone(), () => {
        throw stop;
      }),
    ).rejects.toBe(stop);
    expect(tf.memory().numTensors).toBe(0);
  });

  it('gives the same frames, onsets and contours on WebAssembly as on plain TensorFlow.js', async () => {
    const fast = await pitchFrames(tone(), () => {}, 'wasm');
    const plain = await pitchFrames(tone(), () => {}, 'cpu');
    expect(tf.getBackend()).toBe('cpu');
    await pitchFrames(tone(), () => {}, 'wasm');

    for (const name of ['frames', 'onsets', 'contours'] as const) {
      expect(fast[name]).toHaveLength(plain[name].length);
      let largest = 0;
      fast[name].forEach((row, i) => {
        row.forEach((value, j) => {
          largest = Math.max(largest, Math.abs(value - plain[name][i][j]));
        });
      });
      // The two backends add floats in another order, which shows as about 6e-4 at most here, far below the thresholds that select the notes.
      expect(largest, name).toBeLessThan(2e-3);
    }
  }, 60_000);
});
