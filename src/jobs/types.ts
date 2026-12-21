import type { FailureReason, Step } from '@claudiamatosa/fortissimo-core/engine/types';
import type { BeatGrid, Movement, SungNote } from '@claudiamatosa/fortissimo-core/score/types';
import type { StoredFile } from '../files/fileStore.ts';

export type JobState = 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED' | 'CANCELLED';

export type JobInput = { kind: 'recording'; file: StoredFile } | { kind: 'sheet'; files: StoredFile[] };

export interface SheetResult {
  kind: 'sheet';
  musicXml: string;
  title?: string;
  composer?: string;
  movements: Movement[];
  hardToRead: boolean;
}

export interface RecordingResult {
  kind: 'recording';
  notes: SungNote[];
  beats: BeatGrid;
  /** A WAV file. */
  backing: Uint8Array;
}

/** A recording result as stored: the backing is a file, named by the ID. */
export type StoredRecordingResult = Omit<RecordingResult, 'backing'> & { backingFile: string };

export type JobResult = SheetResult | RecordingResult;

export interface Job {
  id: string;
  state: JobState;
  input: JobInput;
  step?: Step;
  fraction?: number;
  pages?: number;
  failure?: FailureReason;
  /** The backing is stored as a file once the job is done. */
  result?: SheetResult | StoredRecordingResult;
  startedAt?: number;
  endedAt?: number;
}
