# fortissimo API: design

Date: 2026-12-20

## Intent

[fortissimo](https://fortissimo.claudiamatosa.dev) makes scores from recordings and from sheet music entirely in the browser. That needs about 435 MB of models and is slow without WebGPU. This repository is an Apollo GraphQL API that does the same two jobs on a server, for people who host fortissimo themselves:

> A GraphQL API for converting sound and sheet music into music notation that can be read digitally.

The first version is the API alone, with documentation. The fortissimo app keeps working in the browser as now. Connecting the app to the API is later work and is not designed here.

## Goals

- **Recording to score.** An audio file in; the sung or played melody out as notation, with the times of the beats and a backing track without the voice.
- **Sheet music to score.** PDFs, scans and photos in; notation out, with the title, composer and movements.
- The same results as the app for the same file, within what tests can prove.
- One container that someone can run on a computer of their own.
- Documentation built by an npm script and published to GitHub Pages by an action: a reference generated from the schema, and handwritten guides.

## Non-goals

- Editing, saving, playback, following the player through the microphone, and audio or PDF exports. They stay in the browser.
- Reading MusicXML alone. It is already cheap in the browser.
- Accounts, a database, or more than one server working together.
- A published Docker image in the first version.
- Changes to the fortissimo app, other than those `fortissimo-core` needs (below).

## Anti-goals

- Two versions of the rules that turn model output into notation. The app and the API must use the same code.
- A server that contacts anything but the pinned model files.
- Results that lose what the app shows today, such as movements.

## Decisions (made with Claudia)

- **Results are MusicXML with typed fields beside it.** MusicXML alone can't carry everything: movements, the title and the composer come from the page layout, not from the MusicXML that the reader produces, and beat times and the backing track have no place in MusicXML. Other programs read `musicXml` and ignore the rest.
- **The models run in Node, natively**, on `onnxruntime-node`.
- **The shared rules move to a new repository, `fortissimo-core`**, which the app and the API both install at a pinned commit.
- **Documentation is a reference and guides.** A running server also has Apollo Sandbox for trying queries. The published site has no page that sends requests.

## Approaches considered

| | Node, natively (chosen) | Headless browser | Original Python tools |
|---|---|---|---|
| How | The same models on `onnxruntime-node`, ffmpeg for decoding | The server drives Chromium, which runs the same workers as the app | A Python worker runs homr, Demucs, Basic Pitch and Beat This! |
| Speed | All cores, a graphics card where there is one | Like a browser without WebGPU | Fastest |
| Same results as the app | Close, proven by tests | Identical | Different in places |
| Work | Most | Least | Medium, two languages |

A headless browser moves the browser to a server without making anything faster, which is the reason to self-host. The Python tools would replace the browser ports and duplicate every rule about melody, rhythm and movements. Node keeps one language and one set of rules.

For the shared rules, installing the app repository at a pinned commit (no change to the app, but unused dependencies) and a copy with a test for drift were considered. A separate repository was chosen for the clean boundary.

## What this depends on

Three other pieces of work, each with a design and a plan of its own:

1. **A throwaway test of each model in Node.** Done on 2026-12-20: see "What the model tests showed".
2. **`fortissimo-core`** (`../fortissimo-core`, so far only a LICENSE): every rule that decides a result, so that the API writes none of them again. That is `src/core/score` of the app, the layout readers and `recognise.ts` of `src/core/sheet`, the engine types, and also the rules that are inside browser files today: the Basic Pitch thresholds and the "fewer than 8 notes" rule of `engine/worker.ts`, `beatModel.ts` and `signal.ts`, the limits and the mapping of errors to failure reasons of `browserSheetReader.ts`, the checks of `project/sheetSong.ts`, `MAX_SECONDS` of `audio/decode.ts`, and `audio/wav.ts`. The runtime, OpenCV and the XML parser are passed in from outside. (Claude's call, after the reviewer's question: a smaller core would leave two versions of these rules.)
3. **A Node entry for homr-web** (`@claudiamatosa/homr-web/node`): the same `createReader`, on `worker_threads` and `onnxruntime-node`.

The app repository is only changed on a branch cut from `main`, after the work in progress there is merged.

## What the model tests showed

Run in Node 24.18.1 on an Apple M1 Pro, processor only, with `onnxruntime-node` 1.31.1.

| Step | Result | Time |
|---|---|---|
| Decoding with ffmpeg | Works | 0.7 s for 2 minutes of audio |
| Separation (HTDemucs) | Works unchanged: `DemucsProcessor` takes the runtime as an option | 138 s for 2 minutes |
| Notes (Basic Pitch) | Works on plain TensorFlow.js, which is slow | 155 s for 2 minutes |
| Beats (Beat This!) | Works unchanged: `detectBeats` takes the session | 4 s for 2 minutes |
| Sheet music (homr) | Works through `setOrt` and `setCvLoader`. The MusicXML of two pages is identical, byte for byte, to that of `onnxruntime-web` | 11 s a page, against 42 s on WebAssembly in Node |

- Memory peaked at about 2.2 GB for the recording and 1.6 GB for the two pages.
- homr used the float32 segmentation model, as the homr-web tests do. The float16 one is for browsers.
- **Not tested:** PDF pages drawn in Node (PDF.js needs a canvas there), Tesseract in Node, a graphics card (CoreML and WebGPU both failed to start inside the sandbox the tests ran in, which proves nothing), and whether the notes and beats equal those of a browser for the same song.
- **Basic Pitch is the slow part.** Options, to settle in the plan: the WebAssembly backend of TensorFlow.js, `tfjs-node`, or the ONNX export of the Python package, which is another file to pin and may give other notes.

No port is needed for the audio models, and a small one for homr.

## Constraints

- Node 24.18.1, TypeScript, ESM. Packages at exact versions, GitHub actions pinned by commit, models pinned by commit and SHA-256 (the list in `src/core/engine/models.ts` of the app, and `MODELS` of homr-web).
- AGPL-3.0, as the LICENSE already says. homr-web is AGPL with the homr app permission, and the homr weights are CC BY-SA 4.0 and must be credited.
- Memory: a recording takes about 20 MB a minute for each copy, and the audio models 264 MB. Models are freed by ending the worker.
- Limits as in the app: 10 minutes of music, 200 MB a file, 200 files or pages a read. A PDF stops being read as soon as the pages read so far add up to more than 10 minutes.
- Nothing that comes from an upload is trusted.
- Text follows the writing rules of the app: things don't own, want or say anything, and all sentences are plain.

## The graph

Schema first, in `schema.graphql`. Every type, field, argument and enum value has a description, because the reference is made from them. A sketch, not the final names of every field:

```graphql
type Query {
  job(id: ID!): Job
  limits: Limits!
}

type Mutation {
  readSheetMusic(files: [ID!]!): Job!
  transcribeRecording(file: ID!): Job!
  cancelJob(id: ID!): Job!
}

type Subscription {
  jobUpdated(id: ID!): Job!
}

type Job {
  id: ID!
  state: JobState!          # QUEUED, RUNNING, DONE, FAILED, CANCELLED
  step: Step                # the steps the app shows
  fraction: Float           # 0 to 1 within the step
  pages: Int                # pages being read, once known
  position: Int             # place in the line while QUEUED
  failure: FailureReason
  result: Result            # union: SheetScore | RecordingScore
}

type SheetScore {
  musicXml: String!
  title: String
  composer: String
  movements: [Movement!]!   # measure (from 0), title, key
  hardToRead: Boolean!
}

type RecordingScore {
  musicXml(level: Level = BEGINNER): String!
  notes: [Note!]!           # start and end in seconds, MIDI pitch
  beats: BeatGrid!          # every beat in seconds, beats per bar, bpm
  backingUrl: String!
}
```

- **Steps** are those of the app: `tools`, `separate`, `notes`, `score` for a recording, and `readingTools`, `pages`, `reading`, `writing` for sheet music.
- **Failure reasons** are those of the app that can happen on a server: `unsupported`, `download`, `no-melody`, `no-music`, `time-signature`, `no-beat`, `unreadable`, `too-long`, `sound`, `reading-download`, `too-large`, `failed`. A failed job is a job with `state: FAILED`, not a GraphQL error. GraphQL errors are for requests that are wrong: an unknown file ID, a missing key.
- **Sheet music MusicXML** (decided by Claudia) is the MusicXML from the reader, with every part that was read, and with the title, the composer and the movement headings written into it. It is not the violin part that `toMusicXml` writes. The code that adds them to the XML is new, and goes in `fortissimo-core`. Headings look like those `toMusicXml` writes, so that `readMusicXml` finds them again. `movements` counts measures as that file does. The typed fields say the same thing.
- **Recording MusicXML** (decided by Claudia) takes the level as an argument on the field: `musicXml(level: Level = BEGINNER)`, with `BEGINNER`, `INTERMEDIATE` and `EXPERT`, as `makeScore(melody, grid, level)` of the app has them. The job keeps the notes and the beats, and the MusicXML of any level is worked out when it is asked for, by `makeScore` and `toMusicXml`. The models never run again for another level.

## Calls made by Claude (not confirmed one by one)

- **Uploads** go to `POST /files`, a plain HTTP endpoint beside the graph, and return an ID. Multipart uploads inside GraphQL are not used. The backing track is served from `GET /files/:id`, as WAV.
- **Storage**: uploads, jobs and results are on disk, and deleted `KEEP_MINUTES` after the job ends (60 by default). Jobs don't survive a restart.
- **One job at a time**, in a worker thread that is ended after each job. The rest wait in line, up to `MAX_QUEUE` (10 by default). A full line is a GraphQL error.
- **Progress** by polling `job`, and by `jobUpdated` over `graphql-ws` for clients that want it.
- **Access**: an optional `API_KEY`. When set, every request sends it as `Authorization: Bearer`. CORS is off unless `ALLOWED_ORIGINS` is set.
- **Models** are downloaded on first use into `MODELS_DIR`, checked by SHA-256, and kept in a volume.
- **Decoding** is done by ffmpeg, run without a shell, with a time limit, after the type and size of the file are checked.
- **Text recognition** for headings in scans and photos uses `tesseract.js` in Node with the pinned English data, as the app does.
- **Apollo Sandbox** is on unless `NODE_ENV` is `production`. Introspection stays on: the schema is public anyway.
- A `Dockerfile` and a `compose.yaml`, for the processor only. A graphics card is later work.
- `test:real` runs only on a computer that has the files: it takes a folder of songs and PDFs from an environment variable, and nothing copyrighted is committed. Expected titles, composers and movements come from the readings already in the app.

## Documentation

- `npm run docs` builds a static site into `.tmp/site`. `npm run docs:dev` serves it while writing.
- The reference is generated from `schema.graphql`. Use Magidoc if it is still maintained when checked, since it makes the reference and Markdown pages into one site. Otherwise SpectaQL for the reference, inside a Vite site like `site/` of homr-web.
- Guides:
  - Hosting it yourself, with Docker, and every environment variable.
  - A first conversion, step by step, for a PDF and for a recording: upload, start, follow, result.
  - Limits and failure reasons, and what to do about each.
  - Models and licences, with the credit line for the homr weights.
- `.github/workflows/docs.yml` builds on pushes to `main` and publishes with the GitHub Pages actions, like the workflow of homr-web.
- A test fails when anything in the schema has no description.

## Tests

- Unit tests beside each file, with stand-ins for the models, as `e2eEngine.ts` and `e2eSheetReader.ts` do in the app.
- End to end, with stand-ins: a server started in the test, a file uploaded, a job followed to the result by polling and by subscription, a job cancelled, the line filled, files deleted on time, and each failure reason reached.
- `npm run test:real`: one song and the eight readings of `src/core/sheet/readings` in the app through the real models, compared with what the app produces.
- Memory: after a job, the worker has ended and no copy of the recording is left.
- CI runs format, lint, typecheck, unit and end to end tests.

## Left to the builder

- Folder layout, the names of fields beyond the sketch, and the exact shape of `Limits`, `Note`, `BeatGrid`, `Movement` and `Key`, which follow the types of `fortissimo-core`.
- Which HTTP framework details, upload parser and queue implementation to use.
- How close "the same results as the app" has to be for `test:real`, once the model tests show how much the runtimes differ.
