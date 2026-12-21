# fortissimo-api

A GraphQL API for converting sound and sheet music into music notation that can be read digitally.

## Run and test

Use Node 24.18.1 (`.nvmrc`).

```sh
npm ci
npm run dev        # starts the server, restarting on changes
npm run build      # compiles to dist
npm start          # runs the compiled server
npm test           # unit tests
npm run e2e        # end to end tests
npm run lint       # Biome
npm run typecheck  # TypeScript
npm run test:real  # the real models, when REAL_FILES names a folder with songs and sheet music
```

`PORT`, `DATA_DIR`, `MODELS_DIR`, `KEEP_MINUTES`, `MAX_QUEUE`, `API_KEY`, `ALLOWED_ORIGINS`, `NODE_ENV` and `ENGINE` set how the server runs, as read in `src/config.ts`.

## Memory

A recording of two minutes peaks at about 4 GB while it is separated. On macOS, the memory figures of `npm run test:real` need `MallocLargeCache=0`, which the script sets: without it freed blocks stay in a cache of the system, and the process shows 700 MB or more after a job that has ended. A server run directly on macOS holds about 2.2 to 2.4 GB after several jobs, and that memory is reused by the next job, not added to. On Linux, the container (a later task) sets the equivalent for glibc, `MALLOC_MMAP_THRESHOLD_=131072`.

Reading sheet music takes about 1.7 to 1.8 GB at the peak and about 0.8 to 0.9 GB after a job on macOS, and about 12 to 18 seconds a page (19 to 65 seconds for the pieces of two to five pages that were measured). The files of one sheet music job may add up to 200 MB, and each is held in memory while they are read, because homr-web sends them to a thread of its own, and a blob that is backed by a file can't be sent.

`REAL_FILES` for the real tests of sheet music holds `sheet-music` (PDFs, and folders of `page-1.png`, `page-2.png` and so on) and `readings`, the copies of `src/sheet/readings` of fortissimo-core, which `real/sheet.test.ts` lists by name.

## What the server contacts

Only the model addresses pinned in `@claudiamatosa/fortissimo-core` and `@claudiamatosa/homr-web`, each at one exact version with a fixed SHA-256, and only to download a model that is not yet in `MODELS_DIR`.

onnxruntime-node contains telemetry that sends data to Microsoft. The server switches it off, with `ORT_DISABLE_TELEMETRY=1` in the environment of the process, before the library loads (`src/engines/telemetry.ts` and `src/engines/onnx.ts`).

The install script of onnxruntime-node downloads CUDA libraries that the server does not use, from outside the lock file. CI skips it with `ONNXRUNTIME_NODE_INSTALL=skip`.

## Documentation

The documentation site is still to be published.

## Licence

AGPL-3.0-only.
