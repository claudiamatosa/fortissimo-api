# fortissimo-api

A GraphQL API for converting sound and sheet music into music notation that can be read digitally.

> **The model that separates the voice.** Recordings are separated with SCNet small. The author of SCNet states that the weights are under the MIT licence. The model was trained on MUSDB18-HQ, which is offered "for educational purposes only"; whether those terms reach a trained model is not settled ([fortissimo issue 52](https://github.com/claudiamatosa/fortissimo/issues/52)). The code stays under the AGPL-3.0. Details are in [Models and licences](site/guides/models-and-licences.md#scnet).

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
npm run docs       # builds the documentation site into .tmp/site
npm run typecheck  # TypeScript
npm run test:real  # the real models, when REAL_FILES names a folder with songs and sheet music
```

`PORT`, `DATA_DIR`, `MODELS_DIR`, `KEEP_MINUTES`, `MAX_QUEUE`, `MAX_WAITING_BYTES`, `MAX_JOB_MINUTES`, `API_KEY`, `ALLOWED_ORIGINS`, `NODE_ENV` and `ENGINE` set how the server runs, as read in `src/config.ts`.

## Run it in a container

The guide [Host it yourself](site/guides/hosting.md) explains this for someone who runs the server for others, with every setting and the safety steps. The measurements are in this section.

The image holds the server, ffmpeg and nothing that builds code. It runs as the user `node` (uid 1000) and listens on port 4000.

```sh
docker compose up -d --build   # builds the image and starts the server
docker compose ps              # shows "healthy" after about 5 to 10 seconds
docker compose down            # stops it; the volumes stay
```

The health check runs every 2 seconds during the first 20 seconds (`--start-period` and `--start-interval`, which need Docker 25 or later; 29.9.3 was used here), then every 30 seconds. Docker older than 25 fails to build the image, because the flags of the health check are not supported there.

The first job of each kind downloads the models of that kind into the volume `fortissimo-api_models`: 271 MB in all (96 MB for recordings and 175 MB for sheet music), which added about 20 seconds to the first recording job and 31 seconds to the first sheet music job on the machine where this was measured. This is the only time the container contacts the network. Later starts download nothing.

Set `API_KEY`, `ALLOWED_ORIGINS`, `KEEP_MINUTES`, `MAX_QUEUE`, `MAX_WAITING_BYTES`, `MAX_JOB_MINUTES` and `ENGINE` in the environment of the host, or in a `.env` file beside `compose.yaml`. The Settings section of the guide [Host it yourself](site/guides/hosting.md#settings) lists them with the defaults. Set an `API_KEY` before opening the port to a network: without one the server is open.

`compose.yaml` publishes the port on `127.0.0.1` only. To open it to a network, change it to `"4000:4000"`.

| Volume    | Holds                                                                                                                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/models` | The models, in the volume `fortissimo-api_models`. Remove it with `docker volume rm fortissimo-api_models`.                                                                                                         |
| `/data`   | Uploads and results, in the volume `fortissimo-api_data`, on disk. The server empties the folder when it starts, so nothing is kept after a restart. Remove the volume with `docker volume rm fortissimo-api_data`. |
| `/tmp`    | Temporary files, in memory (`tmpfs`, 64 MB). Nothing was written here in the measurements below.                                                                                                                    |

The rest of the file system is read only, all capabilities are dropped and the container can't gain privileges.

The health check is `healthcheck.mjs`, which posts `{ __typename }` with the key, if one is set.

### Memory and disk

Measured in the container on Linux (arm64) with `MALLOC_MMAP_THRESHOLD_=131072`, which the image sets. Figures are GiB and MiB, as `docker stats` prints them.

| Job                                                      | Peak           | After the job                                      |
| -------------------------------------------------------- | -------------- | -------------------------------------------------- |
| Recording of two minutes                                 | 1.8 to 2.0 GiB | 262 to 416 MiB, also after three in a row          |
| Recording of 9 minutes 50 seconds, the longest accepted  | 3.46 GiB       | 372 MiB (after a sheet music job that followed it) |
| Sheet music of two pages, alone                          | 1.2 GiB        | 101 to 369 MiB                                     |
| Sheet music of two pages, right after the long recording | 1.5 GiB        | 372 MiB                                            |

A recording of two minutes took 161 to 172 seconds, a recording of 9 minutes 50 seconds 807 to 847 seconds and two pages of sheet music 50 seconds, once the models were in the volume. Jobs run one at a time: a job that is sent while another runs waits as `QUEUED`. A recording longer than 10 minutes is refused as `TOO_LONG` after 2 seconds, with 297 MiB held.

What counts toward the limit `mem_limit: 6g` (and `memswap_limit: 6g`, so that swap on the host does not hide it) is the process only. Compose reads `6g` as 6 GiB, and the longest recording leaves about 2.54 GiB of it. The host needs at least 8 GiB of memory, so that there is room for the system and for Docker beside the container. The uploads and results are on disk and do not count: with five more uploads of 150 MB waiting (about 730 MiB in `/data`), a recording of 9 minutes 50 seconds peaked at 3.42 GiB, against 3.45 to 3.46 GiB without them, and ended `DONE` with no kill and no restart. The uploads that wait for a job or are used by a job that has not ended hold at most `MAX_WAITING_BYTES` together (2 GiB by default), so the disk holds that much at the most, plus the results (about 100 MB of backing track for the longest recording). A container that goes over the memory limit is stopped, and the running and the waiting jobs are lost.

## Memory

The figures of `npm run test:real` are the resident memory of the process (rss) in MiB, as the test prints them. On macOS, in the run of 2026-12-23, a recording of two minutes peaked at 1764 to 1982 MiB (1.7 to 1.9 GiB) in three jobs. The memory figures need `MallocLargeCache=0`, which the script sets: without it freed blocks stay in a cache of the system, and the process shows 700 MiB or more after a job that has ended. Without it, the process held 2514 and then 1512 MiB (about 2.5 and 1.5 GiB) after the second and third recording, and that memory is reused by the next job, not added to. On Linux, the container sets the equivalent for glibc, `MALLOC_MMAP_THRESHOLD_=131072`.

Reading sheet music takes about 1.6 to 1.7 GiB at the peak and about 0.8 to 0.9 GiB after a job on macOS (1631 to 1759 MiB and 790 to 887 MiB in the run of 2026-12-21), and about 12 to 18 seconds a page (19 to 65 seconds for the pieces of two to five pages that were measured). The files of a sheet music job are not held in memory together: the server gives homr-web the path of each file, and the thread of the reader opens the files one after another, so it holds the bytes of one file at a time, 200 MB at the most, with the pages drawn from it. The main thread and the thread of the job hold none of the bytes.

The real tests of sheet music read these in the folder `REAL_FILES`:

- `readings/`: copies of `src/sheet/readings/*.json` of fortissimo-core. A piece is tested only if a reading of it is here and a source for it is in `sheet-music/`.
- `sheet-music/<reading>.pdf`, or the folder `sheet-music/<reading>/` with `page-1.png`, `page-2.png` and so on, for the pictures of a scan: the file or pictures that the reading of that name was made from (for example `eccles-sonata.pdf` and `eccles-sonata-scan/`). They come from the Mutopia Project and IMSLP files that are in `.tmp/sheet-music` of the app repository.
- `sheet-music/two-pages.pdf` and `sheet-music/two-pages-pictures/page-1.png` and `page-2.png`: `e2e/fixtures/two-pages.pdf`, `page-1.png` and `page-2.png` of the app repository. The tests that need them are skipped when they are absent.
- `odd/`: made by the tests, which write there the truncated PDF, the text renamed `.pdf` and the empty file.

## What the server contacts

Only the model addresses pinned in `@claudiamatosa/fortissimo-core` and `@claudiamatosa/homr-web`, each at one exact version with a fixed SHA-256, and only to download a model that is not yet in `MODELS_DIR`.

onnxruntime-node contains telemetry that sends data to Microsoft. The server switches it off, with `ORT_DISABLE_TELEMETRY=1` in the environment of the process, before the library loads (`src/engines/telemetry.ts` and `src/engines/onnx.ts`).

The install script of onnxruntime-node downloads CUDA libraries that the server does not use, from outside the lock file. CI skips it with `ONNXRUNTIME_NODE_INSTALL=skip`.

## Documentation

The documentation is at https://claudiamatosa.github.io/fortissimo-api/: a reference of the schema, and four guides ([host it yourself](site/guides/hosting.md), [your first conversion](site/guides/first-conversion.md), [limits and failures](site/guides/limits-and-failures.md) and [models and licences](site/guides/models-and-licences.md)). `npm run docs` builds the site into `.tmp/site`, and `npm run docs:dev` serves it on `http://localhost:4001/`, built again each time a page is opened. The guides are in `site/guides`, and `npx vitest run site` checks them against the code and the schema.

## Licence

AGPL-3.0-only.

What is known about the licence of the SCNet weights, which the server downloads for recordings, and of the data they were trained on, is in [Models and licences](site/guides/models-and-licences.md#scnet).
