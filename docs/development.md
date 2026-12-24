# Development

## Commands

Use Node 24.18.1 (`.nvmrc`). The decoding tests and real conversions need `ffmpeg` and `ffprobe`.

```sh
npm ci
npm run dev        # starts the server, restarting on changes
npm run build      # compiles to dist, and copies the schema there
npm start          # runs the compiled server
npm test           # unit tests, and the checks of the guides
npm run e2e        # end to end tests
npm run lint       # Biome
npm run format     # fixes what Biome can fix
npm run typecheck  # TypeScript
npm run codegen    # makes src/graph/generated.ts from the schema
npm run docs       # builds the documentation site into .tmp/site
npm run docs:dev   # serves the documentation site
npm run test:real  # the real models, when REAL_FILES names a folder with songs and sheet music
```

The environment variables are read in `src/config.ts`, and [Host it yourself](../site/guides/hosting.md#settings) lists them with the defaults. `ENGINE=stand-in` gives fixed results without downloading the models.

## Schema

The schema is in `src/graph/schema`. Start with `schema.graphql`, which has the queries, mutations and subscriptions. The other files have the types that they use.

After a change, run `npm run codegen`. Add a new file to `SCHEMA_FILES` in `src/graph/schema.ts` too.

## Documentation site

The site is at https://claudiamatosa.github.io/fortissimo-api/: a reference of the schema, and the guides in `site/guides`. `npm run docs:dev` serves it on `http://localhost:4001/`, built again each time a page is opened. `npx vitest run site` checks the guides against the code and the schema.

## Where the tests are

- **Unit tests** are beside the files they cover, in `src` and `site`. The helpers are in `src/test`.
- **`tests/e2e`** has the end to end tests, which run the whole server with stand-ins for the models.
- **`tests/real`** has the tests with the real models, which need your own music.

## Tests with real music

The real tests of sheet music read these in the folder `REAL_FILES`:

- `readings/`: copies of `src/sheet/readings/*.json` of fortissimo-core. A piece is tested only if a reading of it is here and a source for it is in `sheet-music/`.
- `sheet-music/<reading>.pdf`, or the folder `sheet-music/<reading>/` with `page-1.png`, `page-2.png` and so on, for the pictures of a scan: the file or pictures that the reading of that name was made from (for example `eccles-sonata.pdf` and `eccles-sonata-scan/`). They come from the Mutopia Project and IMSLP files that are in `.tmp/sheet-music` of the app repository.
- `sheet-music/two-pages.pdf` and `sheet-music/two-pages-pictures/page-1.png` and `page-2.png`: `e2e/fixtures/two-pages.pdf`, `page-1.png` and `page-2.png` of the app repository. The tests that need them are skipped when they are absent.
- `odd/`: made by the tests, which write there the truncated PDF, the text renamed `.pdf` and the empty file.

## Memory in the real tests

The figures of `npm run test:real` are the resident memory of the process (rss) in MiB, as the test prints them. On macOS, in the run of 2026-12-23, a recording of two minutes peaked at 1764 to 1982 MiB (1.7 to 1.9 GiB) in three jobs. The memory figures need `MallocLargeCache=0`, which the script sets: without it freed blocks stay in a cache of the system, and the process shows 700 MiB or more after a job that has ended. Without it, the process held 2514 and then 1512 MiB (about 2.5 and 1.5 GiB) after the second and third recording, and that memory is reused by the next job, not added to. On Linux, the container sets the equivalent for glibc, `MALLOC_MMAP_THRESHOLD_=131072`.

Reading sheet music takes about 1.6 to 1.7 GiB at the peak and about 0.8 to 0.9 GiB after a job on macOS (1631 to 1759 MiB and 790 to 887 MiB in the run of 2026-12-21), and about 12 to 18 seconds a page (19 to 65 seconds for the pieces of two to five pages that were measured). The files of a sheet music job are not held in memory together: the server gives homr-web the path of each file, and the thread of the reader opens the files one after another, so it holds the bytes of one file at a time, 200 MB at the most, with the pages drawn from it. The main thread and the thread of the job hold none of the bytes.

## What the server contacts

Only the model addresses pinned in `@claudiamatosa/fortissimo-core` and `@claudiamatosa/homr-web`, each at one exact version with a fixed SHA-256, and only to download a model that is not yet in `MODELS_DIR`.

onnxruntime-node contains telemetry that sends data to Microsoft. The server switches it off, with `ORT_DISABLE_TELEMETRY=1` in the environment of the process, before the library loads (`src/engines/telemetry.ts` and `src/engines/onnx.ts`).

The install script of onnxruntime-node downloads CUDA libraries that the server does not use, from outside the lock file. CI skips it with `ONNXRUNTIME_NODE_INSTALL=skip`.
