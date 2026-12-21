/** The part of demucs-web 1.0.2 that the separation uses; the package has no types. */
declare module 'demucs-web' {
  import type { InferenceSession } from 'onnxruntime-node';

  interface Channels {
    left: Float32Array;
    right: Float32Array;
  }

  export interface DemucsOptions {
    /** onnxruntime-web, or onnxruntime-node, which has the same interface. */
    ort: unknown;
    sessionOptions?: InferenceSession.SessionOptions;
    onProgress?: (progress: { progress: number; currentSegment: number; totalSegments: number }) => void;
  }

  export class DemucsProcessor {
    constructor(options: DemucsOptions);
    session: InferenceSession | null;
    loadModel(model: ArrayBuffer): Promise<InferenceSession>;
    separate(left: Float32Array, right: Float32Array): Promise<Record<'drums' | 'bass' | 'other' | 'vocals', Channels>>;
  }
}
