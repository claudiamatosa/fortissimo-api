import * as score from '@claudiamatosa/fortissimo-core/score/score';
import { describe, expect, it, vi } from 'vitest';
import type { Config } from '../config.ts';
import type { FileStore } from '../files/fileStore.ts';
import type { Queue } from '../jobs/queue.ts';
import type { StoredRecordingResult } from '../jobs/types.ts';
import { createResolvers } from './resolvers.ts';

vi.mock('@claudiamatosa/fortissimo-core/score/score', async (original) => {
  const actual = await original<typeof import('@claudiamatosa/fortissimo-core/score/score')>();
  return { ...actual, makeScore: vi.fn(actual.makeScore) };
});

const stored = (): StoredRecordingResult => ({
  kind: 'recording',
  // A note above the highest note of the simplest level, so that the levels differ.
  notes: Array.from({ length: 16 }, (_, i) => ({ start: i * 0.5, end: i * 0.5 + 0.5, midi: [60, 86, 92][i % 3] })),
  beats: { beats: Array.from({ length: 32 }, (_, i) => i * 0.5), beatsPerBar: 4, bpm: 120 },
  backingFile: 'backing',
});

const resolvers = createResolvers({ config: {} as Config, queue: {} as Queue, files: {} as FileStore, fileBytes: 1 });
const resolve = resolvers.RecordingScore?.musicXml as unknown as (parent: unknown, args: { level: string }) => string;
const musicXmlOf = (result: StoredRecordingResult, level: string) => resolve(result, { level });

describe('RecordingScore.musicXml', () => {
  it('builds the score once for each level of a result, however often it is asked for', () => {
    vi.mocked(score.makeScore).mockClear();
    const result = stored();

    const answers = Array.from({ length: 500 }, () => musicXmlOf(result, 'BEGINNER'));

    expect(new Set(answers).size).toBe(1);
    expect(score.makeScore).toHaveBeenCalledTimes(1);
  });

  it('builds at most three scores for the three levels, and the levels differ', () => {
    vi.mocked(score.makeScore).mockClear();
    const result = stored();

    const [beginner, intermediate, expert] = ['BEGINNER', 'INTERMEDIATE', 'EXPERT'].map((level) =>
      musicXmlOf(result, level),
    );
    for (let i = 0; i < 100; i++) for (const level of ['BEGINNER', 'INTERMEDIATE', 'EXPERT']) musicXmlOf(result, level);

    expect(score.makeScore).toHaveBeenCalledTimes(3);
    expect(new Set([beginner, intermediate, expert]).size).toBe(3);
  });

  it('keeps nothing between two results', () => {
    vi.mocked(score.makeScore).mockClear();

    musicXmlOf(stored(), 'BEGINNER');
    musicXmlOf(stored(), 'BEGINNER');

    expect(score.makeScore).toHaveBeenCalledTimes(2);
  });
});
