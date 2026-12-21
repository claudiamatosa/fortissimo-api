# fortissimo API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An Apollo GraphQL API that turns recordings and sheet music into MusicXML with typed fields beside it, in one self-hosted container, with a documentation site on GitHub Pages.

**Architecture:** An Express server holds the graph, a plain HTTP upload endpoint and a subscription socket. Jobs wait in a line in memory and run one at a time in a worker thread that is ended after each job. The worker calls two engines, which are thin wiring around `fortissimo-core` (every rule that decides a result) and `homr-web/node` (reading pages). Tests replace the engines with stand-ins.

**Tech Stack:** Node 24.18.1, TypeScript, ESM, `@apollo/server` 6 (GraphQL 17) with `@as-integrations/express5`, Express 5, `graphql-ws`, `@graphql-codegen/cli`, `onnxruntime-node` 1.31.1, `demucs-web` 1.0.2, `@spotify/basic-pitch` 1.0.1, `tesseract.js` 7.0.0, `jsdom`, `busboy`, ffmpeg, Biome 2.6.10, Vitest 5.1.2. Every package at an exact version (`npm install --save-exact`).

**Spec:** `docs/superpowers/specs/2026-12-20-fortissimo-api-design.md`

## Global Constraints

- Node 24.18.1 in `.nvmrc`. ESM only. Packages at exact versions, GitHub actions pinned by commit, models pinned by commit and SHA-256.
- AGPL-3.0. The homr weights are credited as: "homr model weights by the homr contributors, https://github.com/liebharc/homr, licensed under CC BY-SA 4.0".
- Limits: 10 minutes of music (`MAX_SECONDS`), 200 MB a file, 200 files or pages a read.
- The server contacts nothing but the pinned model addresses.
- Nothing from an upload is trusted. ffmpeg is run with `execFile`, never through a shell.
- No rule that decides a result is written in this repository. If one is missing from `fortissimo-core`, add it there.
- A failed job is a job with `state: FAILED` and a `failure`. GraphQL errors are only for wrong requests.
- Every type, field, argument and enum value in `schema.graphql` has a description.
- Text (documentation, descriptions, commit messages, comments): things don't own, want, know or say anything. Write "the song name", not "the song's name". Plain technical verbs are fine.
- Temporary files go in `.tmp`, which git ignores. Tests sit beside the file they cover.
- Commits end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Work on a branch, not on `main`. Push only when Claudia asks.

## Before this plan

Two other pieces of work must be finished and pinned by commit. Each has a plan of its own.

**`@claudiamatosa/fortissimo-core`** (`../fortissimo-core`) must export:

```ts
// types
type Difficulty = 'Beginner' | 'Intermediate' | 'Expert';
interface SungNote { start: number; end: number; midi: number }
interface BeatGrid { beats: number[]; beatsPerBar: number; bpm: number }
interface Key { tonic: number; minor: boolean; /* … */ }
interface Movement { measure: number; title?: string; key?: Key }
interface Stereo { left: Float32Array; right: Float32Array }
type FailureReason = /* the list of the app */;
class EngineError extends Error { reason: FailureReason }
const STEPS: readonly ['tools', 'separate', 'notes', 'score'];
const SHEET_STEPS: readonly ['readingTools', 'pages', 'reading', 'writing'];
const SAMPLE_RATE: 44100;
const MAX_SECONDS: 600;
const SHEET_LIMITS: { fileBytes: number; files: number };
const AUDIO_MODELS: { separation: Model; beats: Model };   // url, bytes, sha256

// recording rules
function toMono(left: Float32Array, right: Float32Array): Float32Array;
function halveSampleRate(input: Float32Array): Float32Array;
/** The thresholds, singleLine, cleanMelody and the "fewer than 8 notes" rule, now inside engine/worker.ts. */
/** `tools` is `{ outputToNotesPoly, addPitchBendsToNoteEvents, noteFramesToTime }` of `@spotify/basic-pitch`, passed in so that core does not bring TensorFlow.js along. */
function melodyFromPitch(frames: number[][], onsets: number[][], contours: number[][], vocals: Float32Array, tools: PitchTools): { melody: SungNote[]; tidied: number };
/** detectBeats and buildBeatGrid together; throws EngineError('no-beat'). */
function beatGrid(audio: Stereo, session: BeatSession, tensor: MakeTensor): Promise<BeatGrid>;
function backingOf(audio: Stereo, vocals: Stereo): Stereo;
function makeScore(melody: SungNote[], grid: BeatGrid, level: Difficulty): Score;
function toMusicXml(score: Score, title: string, names: string | [string, string]): string;
function encodeWav(left: Float32Array, right: Float32Array | undefined, sampleRate: number): ArrayBuffer;

// sheet music rules
type ReadStrips = (strips: Strip[], signal: AbortSignal) => Promise<Word[][]>;
function wordsOnPages(layout: PageLayout[], read: ReadStrips, signal: AbortSignal): Promise<PageLayout[]>;
/** Title, composer and movements of a reading, and the checks of sheetSong (unreadable, too-long). */
function describeSheet(musicXml: string, layout: PageLayout[], parser: XmlParser): { title?: string; composer?: string; movements: Movement[] };
/** The MusicXML as read, with the title, composer and movement headings written into it. */
function annotateSheet(musicXml: string, facts: { title?: string; composer?: string; movements: Movement[] }, parser: XmlParser): string;
function failureOfReadError(kind: string): FailureReason;
/** The quarter notes after which reading stops as too long. */
const MOST_QUARTERS: number;
type XmlParser = { parse(text: string): Document; serialize(document: Document): string };
```

**`@claudiamatosa/homr-web/node`** (`../homr-web`) exports `createReader`, `MODELS`, `ReadError` with the same types as the browser entry, without the `providers` and `assets` options. Files are `Blob`s: give it `await openAsBlob(file.path)` from `node:fs`, which reads a file as it is needed. It reads PDFs and pictures in a `worker_threads` thread on `onnxruntime-node`, and needs `onnxruntime-node` 1.31.1 and `@napi-rs/canvas` 1.2.1 installed beside it, as they are optional peer dependencies.

If a name above turns out different in those plans, change this plan first, then build.

## File structure

```
schema.graphql              the graph, with descriptions
codegen.ts                  types into src/graph/generated.ts
src/config.ts               environment variables into one object
src/files/fileStore.ts      files on disk by ID, with expiry
src/files/routes.ts         POST /files, GET /files/:id
src/jobs/types.ts           Job, JobState, JobInput, JobResult
src/jobs/queue.ts           the line: one job at a time, cancel, expiry, events
src/jobs/runInThread.ts     starts worker.ts for one job and ends it
src/jobs/worker.ts          thread entry: picks the engine, posts updates
src/engines/types.ts        RecordingEngine, SheetEngine, EngineUpdate
src/engines/standIn.ts      engines for tests, chosen by ENGINE=stand-in
src/engines/models.ts       downloads a pinned model once, checks SHA-256
src/engines/decode.ts       ffmpeg to 44.1 kHz stereo
src/engines/pitch.ts        Basic Pitch frames from vocals
src/engines/recording.ts    the real RecordingEngine
src/engines/words.ts        ReadStrips with tesseract.js
src/engines/sheet.ts        the real SheetEngine
src/graph/resolvers.ts      queries, mutations, subscription, field resolvers
src/graph/access.ts         API key check
src/server.ts               createServer(config, parts): everything joined
src/main.ts                 reads the config and listens
e2e/                        whole-server tests with stand-ins
real/                       test:real, with real models and local files
site/                       documentation: guides in Markdown, config of the generator
Dockerfile, compose.yaml
.github/workflows/ci.yml, docs.yml
```

## Review Focus

1. **A file that is not what its name says** (a zero-byte file, text renamed `.mp3`, a truncated PDF): the job ends `FAILED` with `unsupported` or `unreadable`, and the next job runs. (Tasks 8 and 10)
2. **A worker that dies** (out of memory, a native crash, an exception outside a promise): the job ends `FAILED` with `failed`, and the line moves on. (Task 5)
3. **A job cancelled while it runs**: the thread is ended at once, uploads and partial results are deleted, and the next job starts. (Task 5)
4. **A file ID that is a path** (`../../etc/passwd`, an absolute path, an ID with a slash): `GET /files/:id` answers 404 and a mutation a GraphQL error; nothing outside `DATA_DIR/files` is read. (Task 3)
5. **A restart with files left on disk**: everything in `DATA_DIR` from before is deleted at start, since the jobs they belonged to are gone. (Task 3)

---

### Task 1: The project, with one passing check of each kind

**Files:**
- Create: `package.json`, `.nvmrc`, `.gitignore`, `tsconfig.json`, `biome.json`, `vitest.config.ts`, `README.md`, `.github/workflows/ci.yml`
- Create: `src/config.ts`, `src/config.test.ts`

**Interfaces:**
- Produces:

```ts
export interface Config {
  port: number;            // PORT, 4000
  dataDir: string;         // DATA_DIR, './data'
  modelsDir: string;       // MODELS_DIR, './models'
  keepMinutes: number;     // KEEP_MINUTES, 60
  maxQueue: number;        // MAX_QUEUE, 10
  apiKey?: string;         // API_KEY
  allowedOrigins: string[];// ALLOWED_ORIGINS, comma separated, [] by default
  sandbox: boolean;        // true unless NODE_ENV is 'production'
  engine: 'real' | 'stand-in'; // ENGINE, 'real'
}
export function readConfig(env: Record<string, string | undefined>): Config;
```

- [ ] **Step 1:** Create the branch `first-version`. Write `package.json` (`"type": "module"`, `"license": "AGPL-3.0-only"`, `"private": true`, the description from the spec) with scripts `dev`, `build` (`tsc -p tsconfig.build.json`), `start`, `lint` (`biome check --error-on-warnings`), `format` (`biome check --write`), `typecheck`, `test` (`vitest run src`), `e2e` (`vitest run e2e`), `test:real`, `codegen`, `docs`, `docs:dev`. `.nvmrc` is `24.18.1`. `.gitignore` has `node_modules`, `dist`, `.tmp`, `data`, `models`. Copy the Biome rules of `../homr-web/biome.json`.
- [ ] **Step 2: Write the failing test** in `src/config.test.ts`:

```ts
it('uses the defaults', () => {
  expect(readConfig({})).toEqual({ port: 4000, dataDir: './data', modelsDir: './models', keepMinutes: 60,
    maxQueue: 10, apiKey: undefined, allowedOrigins: [], sandbox: true, engine: 'real' });
});
it('reads every variable', () => {
  expect(readConfig({ PORT: '8080', KEEP_MINUTES: '5', MAX_QUEUE: '2', API_KEY: 'k', NODE_ENV: 'production',
    ALLOWED_ORIGINS: 'https://a.example, https://b.example', ENGINE: 'stand-in' }))
    .toMatchObject({ port: 8080, keepMinutes: 5, maxQueue: 2, apiKey: 'k', sandbox: false,
      allowedOrigins: ['https://a.example', 'https://b.example'], engine: 'stand-in' });
});
it.each([['PORT', 'abc'], ['KEEP_MINUTES', '0'], ['MAX_QUEUE', '-1'], ['ENGINE', 'other']])
  ('refuses %s=%s', (name, value) => { expect(() => readConfig({ [name]: value })).toThrow(name); });
```

- [ ] **Step 3:** Run `npm test`. Expected: FAIL, `readConfig` is not defined.
- [ ] **Step 4:** Implement `readConfig` in `src/config.ts`.
- [ ] **Step 5:** `ci.yml`: on push and pull request, with `actions/checkout` and `actions/setup-node` at the commits used in `../homr-web/.github/workflows/docs.yml`, run `npm ci`, `lint`, `typecheck`, `test`, `e2e`. `README.md`: the description, how to run and test, a link to the documentation site.
- [ ] **Step 6:** Run `npm run format && npm run lint && npm run typecheck && npm test`. Expected: all exit 0.
- [ ] **Step 7:** Commit: "Start the project, with the settings read from the environment".

### Task 2: The graph, described

**Files:**
- Create: `schema.graphql`, `codegen.ts`, `src/graph/schema.ts`, `src/graph/schema.test.ts`, `src/graph/generated.ts` (generated, committed)

**Interfaces:**
- Produces: `export const typeDefs: string` (the file read once) and the generated `Resolvers` type.

- [ ] **Step 1:** Write `schema.graphql` from the sketch in the spec, complete:
  - `Query { job(id: ID!): Job, limits: Limits! }`
  - `Mutation { readSheetMusic(files: [ID!]!): Job!, transcribeRecording(file: ID!): Job!, cancelJob(id: ID!): Job! }`
  - `Subscription { jobUpdated(id: ID!): Job! }`
  - `enum JobState { QUEUED RUNNING DONE FAILED CANCELLED }`
  - `enum Step { TOOLS SEPARATE NOTES SCORE READING_TOOLS PAGES READING WRITING }`
  - `enum FailureReason { UNSUPPORTED DOWNLOAD NO_MELODY NO_MUSIC TIME_SIGNATURE NO_BEAT UNREADABLE TOO_LONG SOUND READING_DOWNLOAD TOO_LARGE FAILED }`
  - `enum Level { BEGINNER INTERMEDIATE EXPERT }`
  - `type Job { id, state, step, fraction, pages, position, failure, result }` as in the spec
  - `union Result = SheetScore | RecordingScore`
  - `type SheetScore { musicXml: String!, title: String, composer: String, movements: [Movement!]!, hardToRead: Boolean! }`
  - `type RecordingScore { musicXml(level: Level = BEGINNER): String!, notes: [Note!]!, beats: BeatGrid!, backingUrl: String! }`
  - `type Movement { measure: Int!, title: String, key: Key }`, `type Key { tonic: Int!, minor: Boolean! }`
  - `type Note { start: Float!, end: Float!, midi: Int! }`, `type BeatGrid { beats: [Float!]!, beatsPerBar: Int!, bpm: Float! }`
  - `type Limits { seconds: Int!, fileBytes: Float!, files: Int!, queue: Int!, keepMinutes: Int! }`
  - A description on everything, in full sentences, saying units and what counts from 0.
- [ ] **Step 2: Write the failing test** in `src/graph/schema.test.ts`:

```ts
it('describes every type, field, argument and enum value', () => {
  // buildSchema(typeDefs); walk getTypeMap() skipping names that start with '__' and the built-in scalars
  expect(undescribed).toEqual([]);   // undescribed: paths such as 'Job.fraction' or 'Level.EXPERT'
});
it('has the failure reasons of fortissimo-core that a server can meet', () => {
  expect(enumValues('FailureReason')).toEqual(SERVER_REASONS.map(toEnumName));
});
```

  `SERVER_REASONS` is the list in the spec. `toEnumName('no-melody') === 'NO_MELODY'`; export it and `fromEnumName` from `src/graph/schema.ts`.
- [ ] **Step 3:** Run the test. Expected: FAIL until every description is written.
- [ ] **Step 4:** `codegen.ts` with the `typescript` and `typescript-resolvers` plugins, mapping `Job` to `Job` of `src/jobs/types.ts` and both results to their types there. Run `npm run codegen`.
- [ ] **Step 5:** Run `npm test`. Expected: PASS.
- [ ] **Step 6:** Commit: "Describe the graph".

### Task 3: Files on disk

**Files:**
- Create: `src/files/fileStore.ts`, `src/files/fileStore.test.ts`

**Interfaces:**
- Produces:

```ts
export interface StoredFile { id: string; name: string; bytes: number; path: string }
export interface FileStore {
  /** Writes the stream to disk; rejects with TooLarge once it passes the limit, leaving nothing behind. */
  add(name: string, content: Readable, limitBytes: number): Promise<StoredFile>;
  addBytes(name: string, content: Uint8Array): Promise<StoredFile>;
  get(id: string): StoredFile | undefined;      // undefined for anything not issued by add
  remove(ids: string[]): Promise<void>;
}
/** Empties the folder first: files from before a restart belong to no job. */
export function openFileStore(dir: string): Promise<FileStore>;
export class TooLarge extends Error {}
```

  IDs are `crypto.randomUUID()`. Files are stored as `<dir>/files/<id>`, never under the uploaded name.

- [ ] **Step 1: Write the failing tests:** `add` then `get` returns the name and size; `get('../x')`, `get('/etc/passwd')`, `get('a/b')` and an unknown UUID return `undefined`; a stream over the limit rejects with `TooLarge` and leaves the folder empty; `remove` deletes from disk; `openFileStore` on a folder with old files leaves it empty.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. `get` looks the ID up in a `Map`, never on disk.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: "Keep uploads on disk under generated names".

### Task 4: Engines, as an interface and stand-ins

**Files:**
- Create: `src/jobs/types.ts`, `src/engines/types.ts`, `src/engines/standIn.ts`, `src/engines/standIn.test.ts`

**Interfaces:**
- Produces:

```ts
// src/jobs/types.ts
export type JobState = 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED' | 'CANCELLED';
export type JobInput = { kind: 'recording'; file: StoredFile } | { kind: 'sheet'; files: StoredFile[] };
export interface SheetResult { kind: 'sheet'; musicXml: string; title?: string; composer?: string; movements: Movement[]; hardToRead: boolean }
export interface RecordingResult { kind: 'recording'; notes: SungNote[]; beats: BeatGrid; backing: Uint8Array /* WAV */ }
export type JobResult = SheetResult | RecordingResult;
export interface Job {
  id: string; state: JobState; input: JobInput;
  step?: Step; fraction?: number; pages?: number;
  failure?: FailureReason;
  /** The backing is stored as a file once the job is done. */
  result?: SheetResult | (Omit<RecordingResult, 'backing'> & { backingFile: string });
  endedAt?: number;
}

// src/engines/types.ts
export interface EngineUpdate { step: Step; fraction: number; pages?: number }
export interface Engines {
  recording(file: StoredFile, onUpdate: (u: EngineUpdate) => void, signal: AbortSignal): Promise<RecordingResult>;
  sheet(files: StoredFile[], onUpdate: (u: EngineUpdate) => void, signal: AbortSignal): Promise<SheetResult>;
}
export const standInEngines: Engines;
```

- [ ] **Step 1: Write the failing tests** for the stand-ins, which read the name of the file to decide what happens, as `e2eEngine.ts` does in the app:
  - a recording named `song.mp3` reports each of `STEPS` at fractions 0 and 1 and resolves with 16 notes, a grid of 120 bpm, 4 beats to a bar, and a one second WAV;
  - a sheet named `piece.pdf` reports `SHEET_STEPS` with `pages: 2` and resolves with MusicXML, the title "Stand-in piece", the composer "Nobody", two movements (measures 0 and 8, the second titled "II") and `hardToRead: false`;
  - a name starting with `fail-<reason>` (such as `fail-no-melody.mp3`) rejects with `EngineError(reason)`;
  - `crash.mp3` calls `process.exit(1)` when run inside a worker thread (skipped outside one);
  - `slow.mp3` waits until the signal is aborted, then rejects with the reason of the signal.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: "Say what an engine is, with stand-ins for tests".

### Task 5: The line of jobs

**Files:**
- Create: `src/jobs/queue.ts`, `src/jobs/queue.test.ts`, `src/jobs/runInThread.ts`, `src/jobs/worker.ts`, `src/jobs/runInThread.test.ts`

**Interfaces:**
- Consumes: `Engines`, `FileStore`, `Job`, `JobInput`.
- Produces:

```ts
/** Runs one job and resolves with the result; ends whatever ran it when the signal aborts. */
export type Run = (input: JobInput, onUpdate: (u: EngineUpdate) => void, signal: AbortSignal) => Promise<JobResult>;
export interface Queue {
  add(input: JobInput): Job;                    // throws QueueFull
  get(id: string): Job | undefined;
  position(id: string): number | undefined;     // 1 is next; undefined unless QUEUED
  cancel(id: string): Job | undefined;
  /** Every change of a job, as an async iterator that ends when the job does. */
  updates(id: string): AsyncIterableIterator<Job>;
  close(): Promise<void>;
}
export function createQueue(options: { run: Run; files: FileStore; maxQueue: number; keepMinutes: number; now?: () => number }): Queue;
export class QueueFull extends Error {}

// src/jobs/runInThread.ts
export function runInThread(engine: 'real' | 'stand-in', modelsDir: string): Run;
```

  `runInThread` starts `worker.ts` in a `Worker` with `workerData`, passes updates on, and calls `worker.terminate()` in every ending: result, failure, abort. A worker that exits without a result rejects with `EngineError('failed')`. A recording result crosses the thread with the backing buffer transferred.

- [ ] **Step 1: Write the failing queue tests,** with a fake `run` and fake timers:
  - the first job is `RUNNING` at once, the second `QUEUED` with position 1;
  - updates change `step`, `fraction` and `pages`;
  - a resolved run gives `DONE` with the result, and for a recording the backing stored through `files.addBytes` as `backingFile`;
  - a run rejected with `EngineError('no-beat')` gives `FAILED` with `failure: 'no-beat'`; any other error gives `failed`;
  - with `maxQueue: 2`, a third waiting job throws `QueueFull`;
  - cancelling a `QUEUED` job gives `CANCELLED` and it never runs; cancelling the `RUNNING` one aborts the signal, gives `CANCELLED`, and the next starts;
  - after a job ends, the uploads are removed at once, and the job and `backingFile` `keepMinutes` later, when `get` returns `undefined`;
  - `updates(id)` yields each change and returns after `DONE`, `FAILED` or `CANCELLED`; for an ended job it yields once.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement `createQueue`.
- [ ] **Step 4: Write the failing thread tests** in `runInThread.test.ts`, with the stand-in engine: `song.mp3` resolves and the thread count is back to what it was; `fail-no-melody.mp3` rejects with `reason: 'no-melody'`; `crash.mp3` rejects with `reason: 'failed'`; aborting `slow.mp3` rejects within 1 second and the thread has ended.
- [ ] **Step 5:** Implement `runInThread.ts` and `worker.ts`. `worker.ts` imports the real engines with a dynamic `import()` only when `engine` is `'real'`.
- [ ] **Step 6:** Run `npm test`. Expected: PASS.
- [ ] **Step 7:** Commit: "Run one job at a time in a thread that ends with it".

### Task 6: Uploads, the resolvers and the server

**Files:**
- Create: `src/files/routes.ts`, `src/graph/access.ts`, `src/graph/resolvers.ts`, `src/server.ts`, `src/main.ts`
- Create: `e2e/server.ts` (starts a server on a free port with stand-ins and a temporary folder), `e2e/files.test.ts`, `e2e/jobs.test.ts`, `e2e/access.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces:

```ts
export function createServer(config: Config, parts?: { run?: Run }): Promise<{ url: string; close(): Promise<void> }>;
```

  - `POST /files`: `multipart/form-data` with one field `file`, read with `busboy`, limit 200 MB. Answers `201 { "id", "name", "bytes" }`, `413` over the limit, `400` without a file.
  - `GET /files/:id`: the stored file, `audio/wav` for a backing, `404` otherwise.
  - `POST /graphql`, `GET /graphql` (Sandbox when `config.sandbox`), and `graphql-ws` on the same path.
  - With `apiKey`, every route needs `Authorization: Bearer <key>` (compared with `timingSafeEqual`), and the socket takes it from `connectionParams.authorization`. Without it: `401`, and on the socket the connection is closed with the code 4403 of graphql-ws. There is no GraphQL error code for a missing key.
  - CORS only for `allowedOrigins`.
  - GraphQL error codes: `FILE_NOT_FOUND`, `QUEUE_FULL`, `TOO_MANY_FILES` (over 200), `JOB_NOT_FOUND` (for `cancelJob`).
  - `RecordingScore.musicXml(level)` calls `toMusicXml(makeScore(notes, beats, level), name, …)` of core, where `name` is the uploaded file name without the extension. `backingUrl` is `/files/<backingFile>`, relative.
  - `Limits` comes from `MAX_SECONDS`, `SHEET_LIMITS` and the config.

- [ ] **Step 1: Write the failing end to end tests:**
  - `files.test.ts`: an upload answers 201 with an ID; no file answers 400; a body over the limit answers 413 (set a small limit through `parts` for the test); `GET /files/../../etc/passwd` and an unknown ID answer 404.
  - `jobs.test.ts`: upload `song.mp3`, `transcribeRecording`, poll `job` until `DONE`; the result has 16 notes, 120 bpm, `musicXml` that starts with `<?xml`, `musicXml(level: EXPERT)` that also parses with `score-partwise` as its root, and `backingUrl` that downloads as WAV. Upload `piece.pdf`, `readSheetMusic`, and expect the title, composer and two movements. `jobUpdated` over `graphql-ws` yields `RUNNING` with a step, then `DONE`, then completes. Each `fail-<reason>` name gives `FAILED` with the matching enum value, for every value of `FailureReason`. `cancelJob` on `slow.mp3` gives `CANCELLED` and the next job runs. With `MAX_QUEUE=1`, a third job is a `QUEUE_FULL` error. An unknown file ID is `FILE_NOT_FOUND`. `crash.mp3` gives `FAILED` with `FAILED`, and the next job runs. `limits` returns 600 seconds.
  - `access.test.ts`: with `API_KEY`, each route and the socket refuse without the key and work with it; with `ALLOWED_ORIGINS`, a listed origin gets the CORS header and another does not.
- [ ] **Step 2:** Run `npm run e2e`. Expected: FAIL.
- [ ] **Step 3:** Implement the routes, access check, resolvers, `createServer` and `main.ts`.
- [ ] **Step 4:** Run `npm run e2e`. Expected: PASS.
- [ ] **Step 5:** Run all five checks. Commit: "Serve the graph, uploads and progress".

### Task 7: Models, downloaded once and checked

**Files:**
- Create: `src/engines/models.ts`, `src/engines/models.test.ts`

**Interfaces:**
- Produces:

```ts
export interface Model { url: string; bytes: number; sha256: string }
/** The path of the model on disk, downloading it first if needed. Rejects with EngineError(reason). */
export function modelPath(model: Model, dir: string, reason: 'download' | 'reading-download',
  onBytes?: (received: number) => void, signal?: AbortSignal, fetcher?: typeof fetch): Promise<string>;
```

  The file is `<dir>/<sha256>.onnx`, written as `.part` and renamed after the SHA-256 matches.

- [ ] **Step 1: Write the failing tests,** with a fake `fetcher`: a model is downloaded once and the second call fetches nothing; wrong bytes reject with the given reason and leave no file; a file on disk with the wrong SHA-256 is downloaded again; a failed request rejects with the reason; aborting removes the `.part` file; `onBytes` reaches the total.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: "Download each model once and check it".

### Task 8: The recording engine

**Files:**
- Create: `src/engines/decode.ts`, `src/engines/decode.test.ts`, `src/engines/pitch.ts`, `src/engines/recording.ts`, `src/engines/recording.test.ts`
- Create: `real/recording.test.ts`, `vitest.real.config.ts`
- Create: `src/engines/fixtures/tone.wav`, `tone.mp3`, `not-audio.mp3` (text), `empty.mp3`

**Interfaces:**
- Consumes: `modelPath`, and from core `AUDIO_MODELS`, `toMono`, `halveSampleRate`, `melodyFromPitch`, `beatGrid`, `backingOf`, `encodeWav`, `MAX_SECONDS`, `SAMPLE_RATE`, `EngineError`.
- Produces:

```ts
/** 44.1 kHz stereo. Rejects with EngineError: 'unsupported' when ffmpeg can't read it, 'too-long' over MAX_SECONDS. */
export function decode(path: string, signal: AbortSignal): Promise<Stereo>;
/** Basic Pitch on the vocals: frames, onsets and contours. */
export function pitchFrames(vocals: Float32Array, onFraction: (f: number) => void): Promise<{ frames: number[][]; onsets: number[][]; contours: number[][] }>;
export function recordingEngine(modelsDir: string): Engines['recording'];
```

  - `decode` runs `ffprobe` first for the duration, so that a long file is refused before it is decoded, then `ffmpeg -v error -i <path> -f f32le -ac 2 -ar 44100 pipe:1` with `execFile`, a time limit of 120 s and the signal.
  - Separation: `new DemucsProcessor({ ort, sessionOptions: { executionProviders: ['cpu'] }, onProgress })`, as `separate` in `engine/worker.ts` of the app.
  - Steps reported: `tools` while models download, `separate`, `notes`, `score`, each from 0 to 1.
  - Each session is released as soon as its step ends.

- [ ] **Step 1: Write the failing decode tests:** `tone.wav` and `tone.mp3` decode to two channels of the same length, within 1% of the known duration; `not-audio.mp3` and `empty.mp3` reject with `reason: 'unsupported'`; a file whose duration is over 600 s rejects with `too-long` (make it in the test with `ffmpeg -f lavfi -i anullsrc -t 601`, at 8 kHz mono so it is small); an aborted signal rejects at once.
- [ ] **Step 2:** Run. Expected: FAIL. Implement `decode`. Run. Expected: PASS.
- [ ] **Step 3: Choose how Basic Pitch runs, by measuring.** In `.tmp`, time `pitchFrames` on two minutes of audio with `@tensorflow/tfjs-backend-wasm` (exact version matching `@tensorflow/tfjs` of `@spotify/basic-pitch`). Plain TensorFlow.js took 155 s. Keep the WebAssembly backend if it takes 60 s or less and returns the same notes through `melodyFromPitch` as the plain backend. Otherwise try `@tensorflow/tfjs-node` under the same two conditions. If neither passes, stop and report to Claudia: the remaining option, the ONNX export, is another model to pin and may give other notes, which is a decision for Claudia. Write the measurement in the commit message.
- [ ] **Step 4:** Implement `pitch.ts` with the chosen backend, loading `model.json` and the weights from the files of `@spotify/basic-pitch` through `tf.io.fromMemory`.
- [ ] **Step 5: Write the failing engine tests** in `recording.test.ts`, with the models replaced by fakes passed in: the steps arrive in order; an `EngineError('no-beat')` from `beatGrid` passes through; a failed model download rejects with `download`; the result has `notes`, `beats` and a WAV whose header says 44100 Hz and two channels.
- [ ] **Step 6:** Implement `recordingEngine`. Run `npm test`. Expected: PASS.
- [ ] **Step 7: The real test.** `real/recording.test.ts` runs only when `REAL_FILES` is set to a folder: every audio file in `<REAL_FILES>/songs` goes through `recordingEngine`, and the test expects at least 8 notes, a tempo from 40 to 240, memory back under 500 MB after the job, and prints the seconds for each step. `npm run test:real` is `vitest run --config vitest.real.config.ts`.
- [ ] **Step 8:** Run `REAL_FILES=<folder with two-minutes.mp3> npm run test:real`. Expected: PASS.
- [ ] **Step 9:** Commit: "Make scores from recordings".

### Task 9: Words on scanned pages

**Files:**
- Create: `src/engines/words.ts`, `src/engines/words.test.ts`, `src/engines/fixtures/heading.png` (a strip that reads "II. Adagio")

**Interfaces:**
- Consumes: `ReadStrips`, `Strip`, `Word` of core.
- Produces: `export function createStripReader(): { read: ReadStrips; close(): Promise<void> }`

  `tesseract.js` in Node with `@tesseract.js-data/eng` 1.0.0 from `node_modules` (`langPath` set to it, `cacheMethod: 'none'`), so that nothing is downloaded. The same settings as `readStripsInBrowser` in `src/core/sheet/textRecognition.ts` of the app.

- [ ] **Step 1: Write the failing test:** the strip made from `heading.png` gives words that join to "II. Adagio"; no strips gives `[]` without starting Tesseract; an aborted signal rejects; no network request is made (replace `globalThis.fetch` with one that throws).
- [ ] **Step 2:** Run. Expected: FAIL. Implement. Run. Expected: PASS.
- [ ] **Step 3:** Commit: "Read the words above the music of scanned pages".

### Task 10: The sheet music engine

**Files:**
- Create: `src/engines/sheet.ts`, `src/engines/sheet.test.ts`, `real/sheet.test.ts`

**Interfaces:**
- Consumes: `createReader`, `MODELS`, `ReadError` of `@claudiamatosa/homr-web/node`; `modelPath`; `createStripReader`; from core `wordsOnPages`, `describeSheet`, `annotateSheet`, `failureOfReadError`, `MOST_QUARTERS`, `SHEET_LIMITS`, `EngineError`; `jsdom` as the `XmlParser` (`linkedom` reports no error for broken XML, which `readMusicXml` needs for `unreadable`).
- Produces: `export function sheetEngine(modelsDir: string, parts?: { createReader?: typeof createReader }): Engines['sheet']`

  - Steps: `readingTools` while models download, `pages` with `pages: total`, `reading` for the words, `writing` for the MusicXML.
  - `hardToRead` is true when a warning of the reader has `kind: 'low-resolution'`.
  - Reading stops with `too-long` as soon as `quarters > MOST_QUARTERS` and pages remain.
  - `reader.close()` and the strip reader's `close()` run in every ending.

- [ ] **Step 1: Write the failing tests,** with a fake `createReader`: the steps arrive in order; each `ReadError` kind maps through `failureOfReadError`; over 200 files or a file over 200 MB rejects with `too-large` before any model is asked for; progress with `quarters` over the limit and pages left rejects with `too-long`; a `low-resolution` warning gives `hardToRead: true`; the result of `annotateSheet` is what `musicXml` holds, and `describeSheet` the fields; both `close` functions are called after success and after failure.
- [ ] **Step 2:** Run. Expected: FAIL. Implement. Run. Expected: PASS.
- [ ] **Step 3: The real test.** `real/sheet.test.ts`, with `REAL_FILES`: for each file in `<REAL_FILES>/sheet-music` that has a reading of the same piece in `<REAL_FILES>/readings` (copies of `src/core/sheet/readings/*.json` of the app), the title, composer and movements equal those the reading expects. A truncated PDF (the first 1,000 bytes of one) fails with `unreadable`.
- [ ] **Step 4:** Run `REAL_FILES=… npm run test:real`. Expected: PASS.
- [ ] **Step 5:** Run all five checks. Commit: "Make scores from sheet music".

### Task 11: The container

**Files:**
- Create: `Dockerfile`, `compose.yaml`, `.dockerignore`

- [ ] **Step 1:** `Dockerfile`: two stages on `node:24.18.1-bookworm-slim` pinned by digest. The first runs `npm ci` and `npm run build`. The second installs `ffmpeg`, copies `dist`, `schema.graphql` and production `node_modules`, runs as the `node` user, sets `NODE_ENV=production`, `DATA_DIR=/data`, `MODELS_DIR=/models`, exposes 4000, with a `HEALTHCHECK` that asks `{ __typename }`.
- [ ] **Step 2:** `compose.yaml`: the service, port 4000, a named volume for `/models`, a `tmpfs` or volume for `/data`, `API_KEY` from the environment, memory limit 4 GB (the tests peaked at 2.2 GB).
- [ ] **Step 3:** Run `docker compose up --build -d`, then upload `e2e` fixture files with `curl`, start both kinds of job and poll them to `DONE`. Expected: both succeed, and `docker compose down` then `up` starts without downloading the models again.
- [ ] **Step 4:** Commit: "Add the container".

### Task 12: The documentation site and its action

**Files:**
- Create: `site/` (generator config, `guides/hosting.md`, `guides/first-conversion.md`, `guides/limits-and-failures.md`, `guides/models-and-licences.md`), `site/guides.test.ts`, `.github/workflows/docs.yml`
- Modify: `package.json` (`docs`, `docs:dev`), `README.md`

- [ ] **Step 1: Choose the generator.** Check that Magidoc had a release in the last 12 months and builds this schema with Node 24. If so, use it: reference from `schema.graphql`, the guides as pages. If not, use SpectaQL for the reference inside a Vite site built like `../homr-web/site`. Pin the exact version.
- [ ] **Step 2: Write the failing test** `site/guides.test.ts`:
  - every environment variable that `readConfig` reads is named in `hosting.md`;
  - every value of `FailureReason` in the schema has a heading in `limits-and-failures.md`;
  - `models-and-licences.md` contains the credit line of Global Constraints, word for word, and every model address of `AUDIO_MODELS` and homr-web `MODELS`;
  - every GraphQL block in `first-conversion.md` parses and validates against the schema.
- [ ] **Step 3:** Run. Expected: FAIL.
- [ ] **Step 4:** Write the four guides. `first-conversion.md` walks through upload with `curl`, the mutation, polling, the subscription, and reading the result, once for a PDF and once for a recording, with the level argument. `limits-and-failures.md` says for each reason what happened and what to try. Follow the text rules of Global Constraints.
- [ ] **Step 5:** `npm run docs` builds into `.tmp/site`; `npm run docs:dev` serves it. Run `npm run docs` and open `.tmp/site/index.html`. Expected: the reference lists every type with its description, and the four guides are linked.
- [ ] **Step 6:** `docs.yml`: copy `../homr-web/.github/workflows/docs.yml`, with the same pinned actions, running `npm ci`, `npm run lint`, `npm run typecheck`, `npx vitest run site`, `npm run docs`, then the Pages upload and deploy jobs.
- [ ] **Step 7:** Run all five checks. Commit: "Add the documentation site and publish it to GitHub Pages".
- [ ] **Step 8:** Tell Claudia that GitHub Pages must be set to "GitHub Actions" as the source in the settings of the repository before the first deploy.

## Verification of the whole

- `npm run format && npm run lint && npm run typecheck && npm test && npm run e2e`: each exits 0.
- `REAL_FILES=… npm run test:real` passes for one song and the readings.
- `docker compose up`, then `guides/first-conversion.md` followed by hand for one PDF and one MP3.
- `npm run docs`, and after the first push to `main`, the published site opened.
