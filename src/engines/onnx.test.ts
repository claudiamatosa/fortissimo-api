import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { onnx } from './onnx.ts';

/** Starts the file in a thread with `env`, and gives the error it ends with, or 'loaded'. */
function loadInThread(env: Record<string, string>): Promise<unknown> {
  const worker = new Worker(new URL('./onnx.ts', import.meta.url), { env });
  return new Promise((resolve) => {
    worker.once('error', resolve);
    worker.once('exit', () => resolve('loaded'));
  });
}

describe('onnx', () => {
  it('is onnxruntime-node, loaded with the telemetry switched off in the environment of the process', () => {
    expect(typeof onnx.InferenceSession.create).toBe('function');
    expect(process.env.ORT_DISABLE_TELEMETRY).toBe('1');
  });

  // The guard reads the copy of the environment that the thread has, so a Worker started with an `env` of its own could
  // pass it with ORT_DISABLE_TELEMETRY=1 although the main thread never set it. Only code in this repository starts
  // the threads, and none does that.
  it('loads in a thread only when the main thread has switched the telemetry off', async () => {
    expect(await loadInThread({ ORT_DISABLE_TELEMETRY: '1' })).toBe('loaded');
    expect(await loadInThread({})).toMatchObject({ message: expect.stringContaining('ORT_DISABLE_TELEMETRY') });
  });
});
