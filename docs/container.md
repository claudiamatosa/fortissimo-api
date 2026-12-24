# Container

How the Docker image is set up, and the memory, disk and time that were measured. To run the server, start with [Host it yourself](../site/guides/hosting.md), which has every setting and the safety steps.

## The image

The image holds the server, ffmpeg and nothing that builds code. It runs as the user `node` (uid 1000) and listens on port 4000.

| Volume    | Holds                                                                                                                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/models` | The models, in the volume `fortissimo-api_models`. Remove it with `docker volume rm fortissimo-api_models`.                                                                                                         |
| `/data`   | Uploads and results, in the volume `fortissimo-api_data`, on disk. The server empties the folder when it starts, so nothing is kept after a restart. Remove the volume with `docker volume rm fortissimo-api_data`. |
| `/tmp`    | Temporary files, in memory (`tmpfs`, 64 MB). Nothing was written here in the measurements below.                                                                                                                    |

The rest of the file system is read only, all capabilities are dropped and the container can't gain privileges.

## Health check

The health check is `healthcheck.mjs`, which posts `{ __typename }` with the key, if one is set.

The health check runs every 2 seconds during the first 20 seconds (`--start-period` and `--start-interval`, which need Docker 25 or later; 29.9.3 was used here), then every 30 seconds. Docker older than 25 fails to build the image, because the flags of the health check are not supported there.

## Models

The first job of each kind downloads the models of that kind into the volume `fortissimo-api_models`: 271 MB in all (96 MB for recordings and 175 MB for sheet music), which added about 20 seconds to the first recording job and 31 seconds to the first sheet music job on the machine where this was measured. This is the only time the container contacts the network. Later starts download nothing.

## Memory and disk

Measured in the container on Linux (arm64) with `MALLOC_MMAP_THRESHOLD_=131072`, which the image sets. Figures are GiB and MiB, as `docker stats` prints them.

| Job                                                      | Peak           | After the job                                      |
| -------------------------------------------------------- | -------------- | -------------------------------------------------- |
| Recording of two minutes                                 | 1.8 to 2.0 GiB | 262 to 416 MiB, also after three in a row          |
| Recording of 9 minutes 50 seconds, the longest accepted  | 3.46 GiB       | 372 MiB (after a sheet music job that followed it) |
| Sheet music of two pages, alone                          | 1.2 GiB        | 101 to 369 MiB                                     |
| Sheet music of two pages, right after the long recording | 1.5 GiB        | 372 MiB                                            |

A recording of two minutes took 161 to 172 seconds, a recording of 9 minutes 50 seconds 807 to 847 seconds and two pages of sheet music 50 seconds, once the models were in the volume. Jobs run one at a time: a job that is sent while another runs waits as `QUEUED`. A recording longer than 10 minutes is refused as `TOO_LONG` after 2 seconds, with 297 MiB held.

What counts toward the limit `mem_limit: 6g` (and `memswap_limit: 6g`, so that swap on the host does not hide it) is the process only. Compose reads `6g` as 6 GiB, and the longest recording leaves about 2.54 GiB of it. The host needs at least 8 GiB of memory, so that there is room for the system and for Docker beside the container. The uploads and results are on disk and do not count: with five more uploads of 150 MB waiting (about 730 MiB in `/data`), a recording of 9 minutes 50 seconds peaked at 3.42 GiB, against 3.45 to 3.46 GiB without them, and ended `DONE` with no kill and no restart. The uploads that wait for a job or are used by a job that has not ended hold at most `MAX_WAITING_BYTES` together (2 GiB by default), so the disk holds that much at the most, plus the results (about 100 MB of backing track for the longest recording). A container that goes over the memory limit is stopped, and the running and the waiting jobs are lost.
