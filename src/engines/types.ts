import type { Step } from '@claudiamatosa/fortissimo-core/engine/types';
import type { StoredFile } from '../files/fileStore.ts';
import type { RecordingResult, SheetResult } from '../jobs/types.ts';

export interface EngineUpdate {
  step: Step;
  fraction: number;
  pages?: number;
}

/** The code that does a conversion. Rejects with an EngineError when the input can't be converted. */
export interface Engines {
  recording(file: StoredFile, onUpdate: (update: EngineUpdate) => void, signal: AbortSignal): Promise<RecordingResult>;
  sheet(files: StoredFile[], onUpdate: (update: EngineUpdate) => void, signal: AbortSignal): Promise<SheetResult>;
}
