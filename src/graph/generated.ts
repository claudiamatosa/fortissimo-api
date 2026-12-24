import type { GraphQLResolveInfo } from 'graphql';
import type { Job as JobModel, SheetResult as SheetResultModel, StoredRecordingResult as StoredRecordingResultModel } from '../jobs/types.ts';
export type Maybe<T> = T | null;
export type InputMaybe<T> = Maybe<T>;
export type RequireFields<T, K extends keyof T> = Omit<T, K> & { [P in K]-?: NonNullable<T[P]> };
/** All built-in and custom scalars, mapped to their actual values */
export type Scalars = {
  ID: { input: string; output: string; }
  String: { input: string; output: string; }
  Boolean: { input: boolean; output: boolean; }
  Int: { input: number; output: number; }
  Float: { input: number; output: number; }
};

/** The beats of a recording, from which the bars are made. */
export type BeatGrid = {
  __typename?: 'BeatGrid';
  /**
   * The time of every beat, in seconds from the start of the recording. The first beat is on the first
   * bar line.
   */
  beats: Array<Scalars['Float']['output']>;
  /** The number of beats in a bar. */
  beatsPerBar: Scalars['Int']['output'];
  /** The tempo, in beats a minute. */
  bpm: Scalars['Float']['output'];
};

/**
 * Why a job has the state `FAILED`. Some reasons of fortissimo-core are not listed, because they can't
 * happen on a server.
 */
export type FailureReason =
  /**
   * A model file for recordings could not be downloaded or did not match the fingerprint that was
   * expected.
   */
  | 'DOWNLOAD'
  /** Something else went wrong, such as running out of memory. */
  | 'FAILED'
  /** No steady beat was found in the recording. */
  | 'NO_BEAT'
  /** Too few notes were found in the recording to make a melody. */
  | 'NO_MELODY'
  /** No music was found in the pages. */
  | 'NO_MUSIC'
  /**
   * A model file for reading sheet music could not be downloaded or did not match the fingerprint that
   * was expected.
   */
  | 'READING_DOWNLOAD'
  /**
   * Not returned by this server today: a file with sound that can't be decoded ends as `UNSUPPORTED`.
   * It is listed because it is a reason of fortissimo-core.
   */
  | 'SOUND'
  /** A time signature that cannot be used was found. */
  | 'TIME_SIGNATURE'
  /**
   * A file is larger than `Limits.fileBytes`, there are more files or pages than `Limits.files`, or a
   * picture is too large to be read.
   */
  | 'TOO_LARGE'
  /** The music is longer than `Limits.seconds`. */
  | 'TOO_LONG'
  /** The file could not be opened or read, which can mean that it is damaged. */
  | 'UNREADABLE'
  /** The file is not of a type that can be read. */
  | 'UNSUPPORTED';

/**
 * A piece of work: reading sheet music or turning a recording into notation. It ends in the state
 * `DONE`, `FAILED` or `CANCELLED`, and is deleted `Limits.keepMinutes` minutes later.
 */
export type Job = {
  __typename?: 'Job';
  /** Why the job failed. It is null unless `state` is `FAILED`. */
  failure?: Maybe<FailureReason>;
  /** How much of the current step is done, from 0 to 1. It is null when `step` is null. */
  fraction?: Maybe<Scalars['Float']['output']>;
  /** The ID of the job, used to ask for it and to follow it. */
  id: Scalars['ID']['output'];
  /**
   * The number of pages being read, once it is known. It is null for recordings, and for sheet music
   * until the pages are counted.
   */
  pages?: Maybe<Scalars['Int']['output']>;
  /**
   * The place in line while the job is `QUEUED`, where 1 is the job that starts next. It is null in
   * every other state.
   */
  position?: Maybe<Scalars['Int']['output']>;
  /** The score. It is null unless `state` is `DONE`. */
  result?: Maybe<Result>;
  /** The stage in the life of the job. */
  state: JobState;
  /** The stage of the work. It is null while the job is `QUEUED` and once it has ended. */
  step?: Maybe<Step>;
};

/** The stage in the life of a job. */
export type JobState =
  /** The job was stopped by `cancelJob` before it finished. */
  | 'CANCELLED'
  /** The job finished, and `Job.result` holds the score. */
  | 'DONE'
  /** The job could not finish. `Job.failure` holds the reason. */
  | 'FAILED'
  /** The job is waiting in line. `Job.position` shows the place in line. */
  | 'QUEUED'
  /** The job is being worked on. `Job.step` and `Job.fraction` show how far the job has got. */
  | 'RUNNING';

/** A key signature. */
export type Key = {
  __typename?: 'Key';
  /** True for a minor key and false for a major key. */
  minor: Scalars['Boolean']['output'];
  /** The home note as a pitch class, from 0 for C to 11 for B. */
  tonic: Scalars['Int']['output'];
};

/**
 * How a recording is written as notation, as in the fortissimo app. The level sets the highest note
 * that is written and how finely the rhythm is written.
 */
export type Level =
  /** The simplest score. The highest note is MIDI 83, and short notes are joined into longer ones. */
  | 'BEGINNER'
  /** The fullest score. The highest note is MIDI 96, and the rhythm is the finest. */
  | 'EXPERT'
  /** The highest note is MIDI 88, and the rhythm is finer than in `BEGINNER`. */
  | 'INTERMEDIATE';

/** The limits of the server and how long things are kept. */
export type Limits = {
  __typename?: 'Limits';
  /**
   * The largest file that can be uploaded, in bytes. It is a Float, as `waitingBytes` is, so that a
   * larger limit fits.
   */
  fileBytes: Scalars['Float']['output'];
  /** The most files or pages that one `readSheetMusic` job can read. */
  files: Scalars['Int']['output'];
  /**
   * The minutes that an upload waits for a job before it is deleted, and that a job and the results
   * are kept after the job ends.
   */
  keepMinutes: Scalars['Int']['output'];
  /** The most jobs that can wait in line. A job that does not fit is a GraphQL error. */
  queue: Scalars['Int']['output'];
  /** The longest music that can be turned into a score, in seconds. */
  seconds: Scalars['Int']['output'];
  /**
   * The most bytes that all the uploads that wait for a job or are used by a job that has not ended
   * can hold together. An upload that would pass it is refused with the status `507`. It is a Float
   * because it can be larger than a 32-bit integer.
   */
  waitingBytes: Scalars['Float']['output'];
};

/** A part of a piece, such as a movement or a variation. */
export type Movement = {
  __typename?: 'Movement';
  /** The key from this measure on. It is null when the key stays the key of the movement before. */
  key?: Maybe<Key>;
  /**
   * The measure where the movement starts, counted from 0. The first movement can start after measure
   * 0, when the piece has an introduction without a heading.
   */
  measure: Scalars['Int']['output'];
  /**
   * The heading as written in the original, such as `II`, `2. Adagio` or `Var. I`. It is null when
   * only a break was found.
   */
  title?: Maybe<Scalars['String']['output']>;
};

/**
 * The operations that start or stop work. A request that is wrong, such as an unknown file ID or a
 * full line, is a GraphQL error. A job that starts and then cannot finish is not an error: it is a job
 * with the state `FAILED` and a `failure`.
 */
export type Mutation = {
  __typename?: 'Mutation';
  /**
   * Stops a job that is waiting or running, and returns it with the state `CANCELLED`. A job that has
   * ended is returned as it is.
   */
  cancelJob: Job;
  /**
   * Starts reading sheet music from uploaded PDFs, scans and photos. The pages are read in the order
   * of the files, and the result is one score.
   */
  readSheetMusic: Job;
  /**
   * Starts turning an uploaded recording into notation: the melody, the beats and a backing track
   * without the voice.
   */
  transcribeRecording: Job;
};


/**
 * The operations that start or stop work. A request that is wrong, such as an unknown file ID or a
 * full line, is a GraphQL error. A job that starts and then cannot finish is not an error: it is a job
 * with the state `FAILED` and a `failure`.
 */
export type MutationCancelJobArgs = {
  id: Scalars['ID']['input'];
};


/**
 * The operations that start or stop work. A request that is wrong, such as an unknown file ID or a
 * full line, is a GraphQL error. A job that starts and then cannot finish is not an error: it is a job
 * with the state `FAILED` and a `failure`.
 */
export type MutationReadSheetMusicArgs = {
  files: Array<Scalars['ID']['input']>;
};


/**
 * The operations that start or stop work. A request that is wrong, such as an unknown file ID or a
 * full line, is a GraphQL error. A job that starts and then cannot finish is not an error: it is a job
 * with the state `FAILED` and a `failure`.
 */
export type MutationTranscribeRecordingArgs = {
  file: Scalars['ID']['input'];
};

/** A note that was sung or played. */
export type Note = {
  __typename?: 'Note';
  /** The time where the note ends, in seconds from the start of the recording. */
  end: Scalars['Float']['output'];
  /** The pitch as a MIDI number, where 60 is middle C and each step is a semitone. */
  midi: Scalars['Int']['output'];
  /** The time where the note starts, in seconds from the start of the recording. */
  start: Scalars['Float']['output'];
};

/** The operations that read a value. Every one is safe to repeat. */
export type Query = {
  __typename?: 'Query';
  /**
   * The job with this ID, or null when no job has it. Jobs are deleted some minutes after they end
   * (see `Limits.keepMinutes`), so a job that was there can be gone later.
   */
  job?: Maybe<Job>;
  /** The limits of the server and how long things are kept. Read it before sending files. */
  limits: Limits;
};


/** The operations that read a value. Every one is safe to repeat. */
export type QueryJobArgs = {
  id: Scalars['ID']['input'];
};

/** The melody of a recording as notation, with the beats and a backing track. */
export type RecordingScore = {
  __typename?: 'RecordingScore';
  /**
   * The address where the backing track can be downloaded, as a WAV file. It is a path on the server,
   * such as `/files/abc`, and it is deleted with the job.
   */
  backingUrl: Scalars['String']['output'];
  /** The beats of the recording. */
  beats: BeatGrid;
  /**
   * The melody as MusicXML, for a violin. The score is worked out when it is asked for, so every level
   * can be read from one job.
   */
  musicXml: Scalars['String']['output'];
  /** The notes that were sung or played, in order of start time. */
  notes: Array<Note>;
};


/** The melody of a recording as notation, with the beats and a backing track. */
export type RecordingScoreMusicXmlArgs = {
  level?: InputMaybe<Level>;
};

/** What a finished job produced. Ask for `__typename` to tell the two apart. */
export type Result = RecordingScore | SheetScore;

/** The score read from sheet music, with every part that was read. */
export type SheetScore = {
  __typename?: 'SheetScore';
  /** The composer, as printed on the first page. It is null when none was found. */
  composer?: Maybe<Scalars['String']['output']>;
  /**
   * True when a page had staff lines so close together that some notes may be wrong. Check the score
   * against the pages.
   */
  hardToRead: Scalars['Boolean']['output'];
  /**
   * The movements of the piece, in order. It is empty when the piece has one movement and no headings
   * were found.
   */
  movements: Array<Movement>;
  /**
   * The score as MusicXML, with every part that was read. The title, the composer and the headings of
   * the movements are written into it. Other programs can read this field and ignore the rest.
   */
  musicXml: Scalars['String']['output'];
  /** The title of the piece, as printed on the first page. It is null when none was found. */
  title?: Maybe<Scalars['String']['output']>;
};

/**
 * A stage of the work, as the fortissimo app shows it. A recording goes through `TOOLS`, `SEPARATE`,
 * `NOTES` and `SCORE`. Sheet music goes through `READING_TOOLS`, `PAGES`, `READING` and `WRITING`.
 */
export type Step =
  /** Recording: the notes of the melody are found. */
  | 'NOTES'
  /** Sheet music: the pages are opened and drawn. */
  | 'PAGES'
  /** Sheet music: the notes of each page are read. */
  | 'READING'
  /** Sheet music: the models that read pages are loaded, which can include a first download. */
  | 'READING_TOOLS'
  /** Recording: the beats are found and the notes are put into bars. */
  | 'SCORE'
  /** Recording: the voice is separated from the music, which leaves the backing track. */
  | 'SEPARATE'
  /** Recording: the audio models are loaded, which can include a first download. */
  | 'TOOLS'
  /** Sheet music: the pages are joined into one score and the MusicXML is written. */
  | 'WRITING';

/**
 * The operations that send a message each time something changes. They are served over the
 * `graphql-ws` protocol.
 */
export type Subscription = {
  __typename?: 'Subscription';
  /**
   * Sends the job each time the state, the step, the fraction, the pages or the place in line changes,
   * and once more when it ends. Without subscriptions, send the query `job` again and again instead.
   */
  jobUpdated: Job;
};


/**
 * The operations that send a message each time something changes. They are served over the
 * `graphql-ws` protocol.
 */
export type SubscriptionJobUpdatedArgs = {
  id: Scalars['ID']['input'];
};



export type ResolverTypeWrapper<T> = Promise<T> | T;


export type ResolverWithResolve<TResult, TParent, TContext, TArgs> = {
  resolve: ResolverFn<TResult, TParent, TContext, TArgs>;
};
export type Resolver<TResult, TParent = Record<PropertyKey, never>, TContext = Record<PropertyKey, never>, TArgs = Record<PropertyKey, never>> = ResolverFn<TResult, TParent, TContext, TArgs> | ResolverWithResolve<TResult, TParent, TContext, TArgs>;

export type ResolverFn<TResult, TParent, TContext, TArgs> = (
  parent: TParent,
  args: TArgs,
  context: TContext,
  info: GraphQLResolveInfo
) => Promise<TResult> | TResult;

export type SubscriptionSubscribeFn<TResult, TParent, TContext, TArgs> = (
  parent: TParent,
  args: TArgs,
  context: TContext,
  info: GraphQLResolveInfo
) => AsyncIterable<TResult> | Promise<AsyncIterable<TResult>>;

export type SubscriptionResolveFn<TResult, TParent, TContext, TArgs> = (
  parent: TParent,
  args: TArgs,
  context: TContext,
  info: GraphQLResolveInfo
) => TResult | Promise<TResult>;

export interface SubscriptionSubscriberObject<TResult, TKey extends string, TParent, TContext, TArgs> {
  subscribe: SubscriptionSubscribeFn<{ [key in TKey]: TResult }, TParent, TContext, TArgs>;
  resolve?: SubscriptionResolveFn<TResult, { [key in TKey]: TResult }, TContext, TArgs>;
}

export interface SubscriptionResolverObject<TResult, TParent, TContext, TArgs> {
  subscribe: SubscriptionSubscribeFn<any, TParent, TContext, TArgs>;
  resolve: SubscriptionResolveFn<TResult, any, TContext, TArgs>;
}

export type SubscriptionObject<TResult, TKey extends string, TParent, TContext, TArgs> =
  | SubscriptionSubscriberObject<TResult, TKey, TParent, TContext, TArgs>
  | SubscriptionResolverObject<TResult, TParent, TContext, TArgs>;

export type SubscriptionResolver<TResult, TKey extends string, TParent = Record<PropertyKey, never>, TContext = Record<PropertyKey, never>, TArgs = Record<PropertyKey, never>> =
  | ((...args: any[]) => SubscriptionObject<TResult, TKey, TParent, TContext, TArgs>)
  | SubscriptionObject<TResult, TKey, TParent, TContext, TArgs>;

export type TypeResolveFn<TTypes, TParent = Record<PropertyKey, never>, TContext = Record<PropertyKey, never>> = (
  parent: TParent,
  context: TContext,
  info: GraphQLResolveInfo
) => Maybe<TTypes> | Promise<Maybe<TTypes>>;

export type IsTypeOfResolverFn<T = Record<PropertyKey, never>, TContext = Record<PropertyKey, never>> = (obj: T, context: TContext, info: GraphQLResolveInfo) => boolean | Promise<boolean>;

export type NextResolverFn<T> = () => Promise<T>;

export type DirectiveResolverFn<TResult = Record<PropertyKey, never>, TParent = Record<PropertyKey, never>, TContext = Record<PropertyKey, never>, TArgs = Record<PropertyKey, never>> = (
  next: NextResolverFn<TResult>,
  parent: TParent,
  args: TArgs,
  context: TContext,
  info: GraphQLResolveInfo
) => TResult | Promise<TResult>;



/** Mapping of union types */
export type ResolversUnionTypes<_RefType extends Record<string, unknown>> = {
  Result:
    | ( StoredRecordingResultModel )
    | ( SheetResultModel )
  ;
};


/** Mapping between all available schema types and the resolvers types */
export type ResolversTypes = {
  BeatGrid: ResolverTypeWrapper<BeatGrid>;
  Boolean: ResolverTypeWrapper<Scalars['Boolean']['output']>;
  FailureReason: FailureReason;
  Float: ResolverTypeWrapper<Scalars['Float']['output']>;
  ID: ResolverTypeWrapper<Scalars['ID']['output']>;
  Int: ResolverTypeWrapper<Scalars['Int']['output']>;
  Job: ResolverTypeWrapper<JobModel>;
  JobState: JobState;
  Key: ResolverTypeWrapper<Key>;
  Level: Level;
  Limits: ResolverTypeWrapper<Limits>;
  Movement: ResolverTypeWrapper<Movement>;
  Mutation: ResolverTypeWrapper<Record<PropertyKey, never>>;
  Note: ResolverTypeWrapper<Note>;
  Query: ResolverTypeWrapper<Record<PropertyKey, never>>;
  RecordingScore: ResolverTypeWrapper<StoredRecordingResultModel>;
  Result: ResolverTypeWrapper<ResolversUnionTypes<ResolversTypes>['Result']>;
  SheetScore: ResolverTypeWrapper<SheetResultModel>;
  Step: Step;
  String: ResolverTypeWrapper<Scalars['String']['output']>;
  Subscription: ResolverTypeWrapper<Record<PropertyKey, never>>;
};

/** Mapping between all available schema types and the resolvers parents */
export type ResolversParentTypes = {
  BeatGrid: BeatGrid;
  Boolean: Scalars['Boolean']['output'];
  Float: Scalars['Float']['output'];
  ID: Scalars['ID']['output'];
  Int: Scalars['Int']['output'];
  Job: JobModel;
  Key: Key;
  Limits: Limits;
  Movement: Movement;
  Mutation: Record<PropertyKey, never>;
  Note: Note;
  Query: Record<PropertyKey, never>;
  RecordingScore: StoredRecordingResultModel;
  Result: ResolversUnionTypes<ResolversParentTypes>['Result'];
  SheetScore: SheetResultModel;
  String: Scalars['String']['output'];
  Subscription: Record<PropertyKey, never>;
};

export type BeatGridResolvers<ContextType = any, ParentType extends ResolversParentTypes['BeatGrid'] = ResolversParentTypes['BeatGrid']> = {
  beats?: Resolver<Array<ResolversTypes['Float']>, ParentType, ContextType>;
  beatsPerBar?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  bpm?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
};

export type JobResolvers<ContextType = any, ParentType extends ResolversParentTypes['Job'] = ResolversParentTypes['Job']> = {
  failure?: Resolver<Maybe<ResolversTypes['FailureReason']>, ParentType, ContextType>;
  fraction?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  pages?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  position?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  result?: Resolver<Maybe<ResolversTypes['Result']>, ParentType, ContextType>;
  state?: Resolver<ResolversTypes['JobState'], ParentType, ContextType>;
  step?: Resolver<Maybe<ResolversTypes['Step']>, ParentType, ContextType>;
};

export type KeyResolvers<ContextType = any, ParentType extends ResolversParentTypes['Key'] = ResolversParentTypes['Key']> = {
  minor?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  tonic?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type LimitsResolvers<ContextType = any, ParentType extends ResolversParentTypes['Limits'] = ResolversParentTypes['Limits']> = {
  fileBytes?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  files?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  keepMinutes?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  queue?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  seconds?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  waitingBytes?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
};

export type MovementResolvers<ContextType = any, ParentType extends ResolversParentTypes['Movement'] = ResolversParentTypes['Movement']> = {
  key?: Resolver<Maybe<ResolversTypes['Key']>, ParentType, ContextType>;
  measure?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  title?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type MutationResolvers<ContextType = any, ParentType extends ResolversParentTypes['Mutation'] = ResolversParentTypes['Mutation']> = {
  cancelJob?: Resolver<ResolversTypes['Job'], ParentType, ContextType, RequireFields<MutationCancelJobArgs, 'id'>>;
  readSheetMusic?: Resolver<ResolversTypes['Job'], ParentType, ContextType, RequireFields<MutationReadSheetMusicArgs, 'files'>>;
  transcribeRecording?: Resolver<ResolversTypes['Job'], ParentType, ContextType, RequireFields<MutationTranscribeRecordingArgs, 'file'>>;
};

export type NoteResolvers<ContextType = any, ParentType extends ResolversParentTypes['Note'] = ResolversParentTypes['Note']> = {
  end?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  midi?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  start?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
};

export type QueryResolvers<ContextType = any, ParentType extends ResolversParentTypes['Query'] = ResolversParentTypes['Query']> = {
  job?: Resolver<Maybe<ResolversTypes['Job']>, ParentType, ContextType, RequireFields<QueryJobArgs, 'id'>>;
  limits?: Resolver<ResolversTypes['Limits'], ParentType, ContextType>;
};

export type RecordingScoreResolvers<ContextType = any, ParentType extends ResolversParentTypes['RecordingScore'] = ResolversParentTypes['RecordingScore']> = {
  backingUrl?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  beats?: Resolver<ResolversTypes['BeatGrid'], ParentType, ContextType>;
  musicXml?: Resolver<ResolversTypes['String'], ParentType, ContextType, RequireFields<RecordingScoreMusicXmlArgs, 'level'>>;
  notes?: Resolver<Array<ResolversTypes['Note']>, ParentType, ContextType>;
  __isTypeOf?: IsTypeOfResolverFn<ParentType, ContextType>;
};

export type ResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['Result'] = ResolversParentTypes['Result']> = {
  __resolveType: TypeResolveFn<'RecordingScore' | 'SheetScore', ParentType, ContextType>;
};

export type SheetScoreResolvers<ContextType = any, ParentType extends ResolversParentTypes['SheetScore'] = ResolversParentTypes['SheetScore']> = {
  composer?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  hardToRead?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  movements?: Resolver<Array<ResolversTypes['Movement']>, ParentType, ContextType>;
  musicXml?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  title?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  __isTypeOf?: IsTypeOfResolverFn<ParentType, ContextType>;
};

export type SubscriptionResolvers<ContextType = any, ParentType extends ResolversParentTypes['Subscription'] = ResolversParentTypes['Subscription']> = {
  jobUpdated?: SubscriptionResolver<ResolversTypes['Job'], "jobUpdated", ParentType, ContextType, RequireFields<SubscriptionJobUpdatedArgs, 'id'>>;
};

export type Resolvers<ContextType = any> = {
  BeatGrid?: BeatGridResolvers<ContextType>;
  Job?: JobResolvers<ContextType>;
  Key?: KeyResolvers<ContextType>;
  Limits?: LimitsResolvers<ContextType>;
  Movement?: MovementResolvers<ContextType>;
  Mutation?: MutationResolvers<ContextType>;
  Note?: NoteResolvers<ContextType>;
  Query?: QueryResolvers<ContextType>;
  RecordingScore?: RecordingScoreResolvers<ContextType>;
  Result?: ResultResolvers<ContextType>;
  SheetScore?: SheetScoreResolvers<ContextType>;
  Subscription?: SubscriptionResolvers<ContextType>;
};

