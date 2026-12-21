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

## Run it in a container

The image holds the server, ffmpeg and nothing that builds code. It runs as the user `node` (uid 1000) and listens on port 4000.

```sh
docker compose up -d --build   # builds the image and starts the server
docker compose ps              # shows "healthy" after a few seconds
docker compose down            # stops it; the models stay in the volume
```

The first job of each kind downloads its models into the volume `models`: about 435 MB in all, which added about 37 seconds to the first recording job and 31 seconds to the first sheet music job on the machine where this was measured. This is the only time the container contacts the network. Later starts download nothing.

Set these in the environment of the host, or in a `.env` file beside `compose.yaml`:

| Variable          | Use                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `API_KEY`         | Requests must carry `Authorization: Bearer <key>`. Without it the server is open. Set one before opening the port to a network. |
| `ALLOWED_ORIGINS` | Origins that may call the API from a browser, separated by commas.                                                              |

`compose.yaml` publishes the port on `127.0.0.1` only. To open it to a network, change it to `"4000:4000"`.

| Volume    | Holds                                                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/models` | The models, in the named volume `models`. Remove it with `docker volume rm fortissimo-api_models`.                                                  |
| `/data`   | Uploads and results, in memory (`tmpfs`, 2 GB). The contents are gone when the container stops. When it is full, uploads are refused and jobs fail. |
| `/tmp`    | Temporary files, in memory (`tmpfs`, 512 MB).                                                                                                       |

The rest of the file system is read only, all capabilities are dropped and the container can't gain privileges. The health check is `healthcheck.mjs`, which asks `{ __typename }` with the key, if one is set.

Memory, measured in the container on Linux (arm64) with `MALLOC_MMAP_THRESHOLD_=131072`, which the image sets:

| Job                      | Peak          | After the job                            |
| ------------------------ | ------------- | ---------------------------------------- |
| Recording of two minutes | 2.6 to 2.8 GB | 150 to 235 MB, also after three in a row |
| Recording of 9 minutes 50 seconds, the longest that the server accepts | 3.5 GB | 300 MB (after a sheet music job that followed it) |
| Sheet music of two pages | 1.2 GB        | 100 to 370 MB                            |

A recording of two minutes took 141 seconds, a recording of 9 minutes 50 seconds 754 seconds and two pages of sheet music 50 seconds, once the models were in the volume. The limit `mem_limit: 4g` leaves about 0.5 GB over the peak of the longest recording, so do not lower it. Jobs run one at a time: a job that is sent while another runs waits as `QUEUED`. A recording longer than 10 minutes is refused as `TOO_LONG` after 2 seconds, with no extra memory.

## Memory

A recording of two minutes peaks at about 4 GB while it is separated. On macOS, the memory figures of `npm run test:real` need `MallocLargeCache=0`, which the script sets: without it freed blocks stay in a cache of the system, and the process shows 700 MB or more after a job that has ended. A server run directly on macOS holds about 2.2 to 2.4 GB after several jobs, and that memory is reused by the next job, not added to. On Linux, the container sets the equivalent for glibc, `MALLOC_MMAP_THRESHOLD_=131072`.

Reading sheet music takes about 1.7 to 1.8 GB at the peak and about 0.8 to 0.9 GB after a job on macOS, and about 12 to 18 seconds a page (19 to 65 seconds for the pieces of two to five pages that were measured). The files of one sheet music job may add up to 200 MB, and each is held in memory while they are read, because homr-web posts them to a separate thread, and a blob that is backed by a file can't be posted to another thread.

The real tests of sheet music read these in the folder `REAL_FILES`:

- `readings/`: copies of `src/sheet/readings/*.json` of fortissimo-core. A piece is tested only if its reading is here and its source is in `sheet-music/`.
- `sheet-music/<reading>.pdf`, or the folder `sheet-music/<reading>/` with `page-1.png`, `page-2.png` and so on, for the pictures of a scan: the file or pictures that the reading of that name was made from (for example `eccles-sonata.pdf` and `eccles-sonata-scan/`). They come from the Mutopia Project and IMSLP files that are in `.tmp/sheet-music` of the app repository.
- `sheet-music/two-pages.pdf` and `sheet-music/two-pages-pictures/page-1.png` and `page-2.png`: `e2e/fixtures/two-pages.pdf`, `page-1.png` and `page-2.png` of the app repository. The tests that need them are skipped when they are absent.
- `odd/`: made by the tests, which write there the truncated PDF, the text renamed `.pdf` and the empty file.

## What the server contacts

Only the model addresses pinned in `@claudiamatosa/fortissimo-core` and `@claudiamatosa/homr-web`, each at one exact version with a fixed SHA-256, and only to download a model that is not yet in `MODELS_DIR`.

onnxruntime-node contains telemetry that sends data to Microsoft. The server switches it off, with `ORT_DISABLE_TELEMETRY=1` in the environment of the process, before the library loads (`src/engines/telemetry.ts` and `src/engines/onnx.ts`).

The install script of onnxruntime-node downloads CUDA libraries that the server does not use, from outside the lock file. CI skips it with `ONNXRUNTIME_NODE_INSTALL=skip`.

## Documentation

The documentation site is still to be published.

## Licence

AGPL-3.0-only.
