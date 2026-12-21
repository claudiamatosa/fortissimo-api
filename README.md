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
npm run test:real  # the real models, when REAL_FILES names a folder with songs
```

`PORT`, `DATA_DIR`, `MODELS_DIR`, `KEEP_MINUTES`, `MAX_QUEUE`, `API_KEY`, `ALLOWED_ORIGINS`, `NODE_ENV` and `ENGINE` set how the server runs, as read in `src/config.ts`.

## Memory

A recording of two minutes peaks at about 4 GB while it is separated. On macOS, the memory figures of `npm run test:real` need `MallocLargeCache=0`, which the script sets: without it freed blocks stay in a cache of the system, and the process shows 700 MB or more after a job that has ended. A server run directly on macOS holds about 2.2 to 2.4 GB after several jobs, and that memory is reused by the next job, not added to. On Linux, the container (a later task) sets the equivalent for glibc, `MALLOC_MMAP_THRESHOLD_=131072`.

## What the server contacts

Only the model addresses pinned in `@claudiamatosa/fortissimo-core`, each at one exact version with a fixed SHA-256, and only to download a model that is not yet in `MODELS_DIR`.

onnxruntime-node contains telemetry that sends data to Microsoft. The server switches it off, with `ORT_DISABLE_TELEMETRY=1` in the environment of the process, before the library loads (`src/engines/telemetry.ts` and `src/engines/onnx.ts`).

The install script of onnxruntime-node downloads CUDA libraries that the server does not use, from outside the lock file. CI skips it with `ONNXRUNTIME_NODE_INSTALL=skip`.

## Documentation

The documentation site is still to be published.

## Licence

AGPL-3.0-only.
