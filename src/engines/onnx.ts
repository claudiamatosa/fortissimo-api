import { createRequire } from 'node:module';
import { isMainThread } from 'node:worker_threads';
import { switchOffTelemetry, telemetryIsOff } from './telemetry.ts';

if (isMainThread) switchOffTelemetry();
else if (!telemetryIsOff()) {
  throw new Error('onnxruntime-node loads in a thread only after the main thread sets ORT_DISABLE_TELEMETRY=1.');
}

/** onnxruntime-node, which is loaded only here, once the telemetry is off. */
export const onnx: typeof import('onnxruntime-node') = createRequire(import.meta.url)('onnxruntime-node');

/**
 * The options of every session: on the processor, without the memory arena, which keeps the most memory any run has
 * needed until the session is released. Measured on two minutes of music, separation peaks at 4.0 GB without the arena
 * and 5.4 GB with it, in the same time.
 */
export const SESSION_OPTIONS = {
  executionProviders: ['cpu'],
  enableCpuMemArena: false,
} satisfies import('onnxruntime-node').InferenceSession.SessionOptions;
