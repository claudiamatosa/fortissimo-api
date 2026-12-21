import { MAX_SECONDS } from '@claudiamatosa/fortissimo-core/audio/limits';
import { toMusicXml } from '@claudiamatosa/fortissimo-core/score/musicxml';
import { DIFFICULTIES, makeScore } from '@claudiamatosa/fortissimo-core/score/score';
import { SHEET_LIMITS } from '@claudiamatosa/fortissimo-core/sheet/limits';
import { GraphQLError } from 'graphql';
import type { Config } from '../config.ts';
import type { FileStore, StoredFile } from '../files/fileStore.ts';
import { type Queue, QueueFull } from '../jobs/queue.ts';
import type { Job, StoredRecordingResult } from '../jobs/types.ts';
import type { Resolvers } from './generated.ts';
import { fromEnumName, toEnumName } from './schema.ts';

interface Dependencies {
  config: Config;
  queue: Queue;
  files: FileStore;
  /** The largest upload, in bytes. */
  fileBytes: number;
}

const refuse = (code: string, message: string) => new GraphQLError(message, { extensions: { code } });

/** The name of an upload without the extension, which is the title of the score. */
const titleOf = (name: string) => name.replace(/\.[^.]*$/, '') || name;

export function createResolvers({ config, queue, files, fileBytes }: Dependencies): Resolvers {
  // The IDs of uploads that a job has taken. An upload belongs to one job only.
  const claimed = new Set<string>();
  // The name of the upload of a recording, which RecordingScore.musicXml uses as the title.
  const titles = new WeakMap<StoredRecordingResult, string>();
  // The MusicXML of each level of a result, built once, because one request can hold the field many times.
  const written = new WeakMap<StoredRecordingResult, Map<string, string>>();

  /** The uploads with these IDs. Nothing is taken until `claim` is called, so a mutation that fails leaves them be. */
  const uploads = (ids: string[]): StoredFile[] => {
    for (const id of claimed) if (!files.get(id)) claimed.delete(id);
    const found = ids.map((id) => files.get(id));
    const usable = found.every(
      (file, index) => file && !file.result && !claimed.has(file.id) && ids.indexOf(file.id) === index,
    );
    if (!usable) throw refuse('FILE_NOT_FOUND', 'No upload has one of these IDs, or one of them is used already.');
    return found as StoredFile[];
  };

  const start = (taken: StoredFile[], input: Job['input']): Job => {
    try {
      const job = queue.add(input);
      for (const file of taken) claimed.add(file.id);
      files.take(taken.map((file) => file.id));
      return job;
    } catch (error) {
      if (error instanceof QueueFull) throw refuse('QUEUE_FULL', error.message);
      throw error;
    }
  };

  return {
    Query: {
      job: (_, { id }) => queue.get(id) ?? null,
      limits: () => ({
        seconds: MAX_SECONDS,
        fileBytes,
        files: SHEET_LIMITS.files,
        queue: config.maxQueue,
        keepMinutes: config.keepMinutes,
        waitingBytes: config.maxWaitingBytes,
      }),
    },

    Mutation: {
      readSheetMusic(_, { files: ids }) {
        if (ids.length === 0) throw refuse('BAD_USER_INPUT', 'Send at least one file ID.');
        if (ids.length > SHEET_LIMITS.files) {
          throw refuse('TOO_MANY_FILES', `Send at most ${SHEET_LIMITS.files} file IDs.`);
        }
        const taken = uploads(ids);
        return start(taken, { kind: 'sheet', files: taken });
      },

      transcribeRecording(_, { file }) {
        const [taken] = uploads([file]);
        return start([taken], { kind: 'recording', file: taken });
      },

      cancelJob(_, { id }) {
        const job = queue.cancel(id);
        if (!job) throw refuse('JOB_NOT_FOUND', 'No job has this ID.');
        return job;
      },
    },

    Subscription: {
      jobUpdated: {
        subscribe(_, { id }) {
          const jobs = queue.updates(id);
          const iterator: AsyncIterableIterator<{ jobUpdated: Job }> = {
            [Symbol.asyncIterator]: () => iterator,
            async next() {
              const { done, value } = await jobs.next();
              return done ? { done: true, value: undefined } : { done: false, value: { jobUpdated: value } };
            },
            // Ends the job iterator itself, so that a client that leaves does not wait for the next change.
            return: async () => {
              await jobs.return?.();
              return { done: true, value: undefined };
            },
          };
          return iterator;
        },
      },
    },

    Job: {
      // The step and the fraction are shown only while the job runs.
      step: (job) => (job.state === 'RUNNING' && job.step ? (toEnumName(job.step) as never) : null),
      fraction: (job) => (job.state === 'RUNNING' && job.step ? (job.fraction ?? null) : null),
      position: (job) => queue.position(job.id) ?? null,
      failure: (job) => (job.failure ? (toEnumName(job.failure) as never) : null),
      result(job) {
        const { result } = job;
        if (job.state !== 'DONE' || !result) return null;
        if (result.kind === 'recording' && job.input.kind === 'recording') {
          titles.set(result, titleOf(job.input.file.name));
        }
        return result;
      },
    },

    Result: {
      __resolveType: (result) => (result.kind === 'sheet' ? 'SheetScore' : 'RecordingScore'),
    },

    RecordingScore: {
      musicXml(score, { level }) {
        const difficulty = fromEnumName(DIFFICULTIES, level ?? 'BEGINNER') ?? 'Beginner';
        const levels = written.get(score) ?? new Map<string, string>();
        written.set(score, levels);
        let xml = levels.get(difficulty);
        if (xml === undefined) {
          xml = toMusicXml(makeScore(score.notes, score.beats, difficulty), titles.get(score) ?? 'Recording', 'Violin');
          levels.set(difficulty, xml);
        }
        return xml;
      },
      backingUrl: (score) => `/files/${score.backingFile}`,
    },
  };
}
