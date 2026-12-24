# Host it yourself

With this guide you go from nothing to a running server, and then through the settings, the memory and disk you need, and what to do before other people can reach it. You need to be comfortable with Docker and a terminal. You do not need to know GraphQL: the next guide, [Your first conversion](first-conversion.md), shows every request.

## What you need

- Docker 25 or later, with Docker Compose. Older versions fail to build the image, because the health check uses the flags `--start-period` and `--start-interval`.
- At least 6 GiB of memory for the container, on a host with at least 8 GiB. A recording of 9 minutes 50 seconds, the longest measured, peaks at 3.46 GiB. See [Memory](#memory).
- Disk for the models (about 271 MB, once) and for the uploads and results. See [Disk](#disk).
- An internet connection for the first job of each kind, which downloads the models. After that the server contacts nothing. See [What the server contacts](#what-the-server-contacts).

## Start the server with Docker

```sh
git clone https://github.com/claudiamatosa/fortissimo-api.git
cd fortissimo-api
docker compose up -d --build
docker compose ps
```

`docker compose ps` shows `healthy` after about 5 to 10 seconds. The health check runs every 2 seconds during the first 20 seconds, then every 30 seconds. To see the log, run `docker compose logs api`. Every line of the server starts with the time. The server writes one line when it starts, one when a job starts and one when it ends, one for each request that ends with the status `500` or with an error after the response started, one for each GraphQL request or event of a subscription, over HTTP or over the socket, that ends with errors `INTERNAL_SERVER_ERROR` (with the number of errors when there are several), and one for each other fault of the server in a job or in the store, such as a file that can't be opened or removed, or a thread that can't be ended. A line holds the ID of the job, the kind and the size in bytes of the files, the state, the failure reason and, for a fault of the server, the cause: a fixed text of the server, the code of a system error such as `EACCES open`, or the name of an unexpected error such as `SyntaxError`. A request is named by the method and the route, such as `POST /files`, and a GraphQL error by the kind of operation and the field of the schema, such as `query` and `limits`. The lines of the server hold nothing of an upload: not what a file holds, not the name of a file, not a path, and no key. A library that the server uses can still print a line, such as a warning about a model. PDF.js is set to print nothing about a file, and a test checks this. To stop the server, run `docker compose down`: the volumes stay.

Check that the server responds:

```sh
curl http://localhost:4000/graphql -H 'content-type: application/json' -d '{"query":"{ limits { seconds fileBytes files queue keepMinutes } }"}'
```

The response holds the limits of this server:

```json
{ "data": { "limits": { "seconds": 600, "fileBytes": 209715200, "files": 200, "queue": 10, "keepMinutes": 60 } } }
```

If the command ends with `connection refused`, run `docker compose ps` and `docker compose logs api` and read the last lines.

### What the first start does

The first start downloads nothing. The models are downloaded by the first job of each kind, into the volume `fortissimo-api_models`, and every later start and job uses the copy in the volume:

- Recordings: 96 MB (two models). On the machine where this was measured, the first recording job took about 20 seconds longer.
- Sheet music: 175 MB (six models). The first sheet music job took about 31 seconds longer.
- In all, 271 MB. The job has the step `TOOLS` (recordings) or `READING_TOOLS` (sheet music) while this happens, and `fraction` shows how much is downloaded.

Each model is checked against a fixed SHA-256 fingerprint before it is used. [Models and licences](models-and-licences.md) lists them. To download the models again, run `docker volume rm fortissimo-api_models` while the container is stopped.

To try the setup without downloading anything, put `ENGINE=stand-in` in a `.env` file beside `compose.yaml` before you start the server (see [Settings](#settings)). The server then returns fixed results, so that you can follow the guides at once. Remove the setting for real conversions.

## Settings

The server reads these variables of the environment. With Docker, set the seven that `compose.yaml` passes to the container in the environment of the host, or in a `.env` file beside `compose.yaml`. The other four are fixed by the image and by `compose.yaml`, and are for running without Docker (see [Without Docker](#without-docker)).

| Variable            | Default                             | Use                                                                                                                                                                                                                              | Passed by compose.yaml |
| ------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `API_KEY`           | none                                | A key that every request must carry as `Authorization: Bearer <key>`. Without it the server is open. See [Keep it safe](#keep-it-safe).                                                                                          | Yes                    |
| `ALLOWED_ORIGINS`   | none                                | The origins of web pages that may call the API from a browser, separated by commas, such as `https://app.example`.                                                                                                               | Yes                    |
| `KEEP_MINUTES`      | `60`                                | How many minutes an upload that no job has taken, and a finished job with the results of the job, are kept. From 1 to 35791 (about 24 days).                                                                                     | Yes                    |
| `MAX_QUEUE`         | `10`                                | How many jobs may wait while another runs. At least 1. See [One job at a time](#one-job-at-a-time).                                                                                                                              | Yes                    |
| `MAX_WAITING_BYTES` | `2147483648` (2 GiB)                | The most bytes that all the uploads that wait for a job or are used by a job that has not ended may hold together, as a whole number. At least 209715200 (200 MB), so that one file of the largest size fits. See [Disk](#disk). | Yes                    |
| `MAX_JOB_MINUTES`   | `120`                               | How many minutes a job may run. A job that runs longer ends as `FAILED` with `FAILED`, and the next job starts. From 1 to 35791. See [One job at a time](#one-job-at-a-time).                                                    | Yes                    |
| `ENGINE`            | `real`                              | `real` runs the models. `stand-in` replaces them with fixed results.                                                                                                                                                             | Yes                    |
| `PORT`              | `4000`                              | The port the server listens on. In the container it is 4000, which `compose.yaml` publishes and the health check uses. Without Docker, `0` gives a free port that the system assigns.                                            | No                     |
| `DATA_DIR`          | `./data` (`/data` in the image)     | The folder for uploads and results. The server empties it when it starts, so nothing is kept after a restart.                                                                                                                    | No                     |
| `MODELS_DIR`        | `./models` (`/models` in the image) | The folder for the models.                                                                                                                                                                                                       | No                     |
| `NODE_ENV`          | `production` in the image           | Unless it is `production`, the server shows the Apollo Sandbox at `/graphql` and puts stack traces in error responses.                                                                                                           | No                     |

A variable that is not set, or is empty, has the default. A number that is not a whole number, or is outside the range, stops the server at start with a message such as `KEEP_MINUTES must be a whole number from 1 to 35791, not "0"`. 35791 minutes is the longest time that a timer of Node can wait.

To set a variable that `compose.yaml` does not pass, add it under `environment:` there, and change the published port too if you change `PORT`.

## Memory

The figures below were measured in the container on Linux (arm64), as `docker stats` prints them.

| Job                                                      | Peak           | After the job                                      |
| -------------------------------------------------------- | -------------- | -------------------------------------------------- |
| Recording of two minutes                                 | 1.8 to 2.0 GiB | 262 to 416 MiB, also after three in a row          |
| Recording of 9 minutes 50 seconds, the longest accepted  | 3.46 GiB       | 372 MiB (after a sheet music job that followed it) |
| Sheet music of two pages, alone                          | 1.2 GiB        | 101 to 369 MiB                                     |
| Sheet music of two pages, right after the long recording | 1.5 GiB        | 372 MiB                                            |

`compose.yaml` sets `mem_limit: 6g` and `memswap_limit: 6g`, so that swap on the host does not hide the limit. Only the process counts toward the limit. Compose reads `6g` as 6 GiB, and the longest recording leaves about 2.54 GiB of it. The host needs at least 8 GiB of memory, so that there is room for the system and for Docker beside the container. Do not lower the limit.

A container that goes over the limit is stopped, and the running job and the waiting jobs are lost. The server starts again (`restart: unless-stopped`), and the people who sent those jobs find them gone: asking for a job that no longer exists returns `null`.

The times were 161 to 172 seconds for a recording of two minutes, 807 to 847 seconds for a recording of 9 minutes 50 seconds, and 50 seconds for two pages of sheet music, once the models were in the volume. Expect other times on another computer.

## Disk

- The models take 271 MB in the volume `fortissimo-api_models`.
- Uploads and results are on disk in the volume `fortissimo-api_data`, and do not count toward the memory limit. An upload that no job takes is deleted after `KEEP_MINUTES`, and so is a finished job with the backing track.
- The uploads that wait for a job or are used by a job that has not ended hold at most `MAX_WAITING_BYTES` together, 2 GiB by default. An upload that no job takes waits for `KEEP_MINUTES` at the most, and the uploads of a job are deleted when the job ends. The disk holds that much at the most, plus the results. A backing track for the longest recording is about 100 MB. An upload that would pass the limit is refused with `507`.
- `/tmp` in the container is in memory (64 MB) and was not used in the measurements.

If the disk of the host has less room than `MAX_WAITING_BYTES` plus the results, lower `MAX_WAITING_BYTES`. Set an `API_KEY` too, so that only people you trust can upload, and a smaller `KEEP_MINUTES`, so that waiting uploads are deleted sooner. A reverse proxy limits the size of one request, not the total on disk. Without a key, anyone who can reach the port can fill the disk up to `MAX_WAITING_BYTES`, and then uploads are refused.

## One job at a time

Jobs run one at a time. A job that is sent while another runs waits in line with the state `QUEUED`, and `position` holds the place of the job in line, where 1 starts next. Up to `MAX_QUEUE` jobs may wait. A job that does not fit is refused with the error `QUEUE_FULL`, and the upload stays, so you can start the job again later. [Limits and failures](limits-and-failures.md) lists every limit.

A job may run for `MAX_JOB_MINUTES`, 120 by default. A job that runs longer, such as one on a file that makes a model hang, ends as `FAILED` with `FAILED`, every program it started is ended, the next job starts, and the log has a line about it. The longest job measured, a recording of 9 minutes 50 seconds, took about 14 minutes, and 200 pages of sheet music take about 40 to 60 minutes at 12 to 18 seconds a page. On a slower computer, or with long sheet music, set a higher value.

## Keep it safe

`compose.yaml` publishes the port on `127.0.0.1`, so only the computer that runs the container can reach it. Everything below applies when you open it to a network, for example by changing the port line to `"4000:4000"`.

- Set `API_KEY` before you open the port to a network. Without a key, anyone who can reach the port can start jobs and fill the disk. Use a long random value, for example the output of `openssl rand -hex 32`. Requests then carry `Authorization: Bearer <key>`, and the key of a subscription goes in the first message of the socket (see [Your first conversion](first-conversion.md)). The key is compared in constant time.
- A server without a key on a private network can still be reached by a web page that points a domain at it, so a key is the protection there too.
- `ALLOWED_ORIGINS` is for web pages on other sites that call the API from a browser. A page of another site that is not listed can neither read responses nor open the socket, and an upload or a download from it is refused with `403`, so that it can't fill the disk of a server without a key. Programs such as `curl` send no origin, so this setting does not limit them: the key does.
- `NODE_ENV=production`, which the image sets, turns the Apollo Sandbox and the error details (stack traces) off. Leave it on for a server that other people use. Introspection stays on, also in production, because the schema is public: tools that build types from the server, such as GraphQL Code Generator, work against the container.
- The server uses plain HTTP and listens on every network interface inside the container. For anything beyond the local network, put a reverse proxy with TLS in front, so that the key and the uploads are not sent in the clear. With Caddy, which proxies the web socket of subscriptions too, the whole file is:

  ```
  convert.example.org {
      reverse_proxy 127.0.0.1:4000
  }
  ```

  Set the request body limit of the proxy to at least 200 MB, and the time limit of a request of the proxy, if it has one, to at least 60 minutes, or uploads end with an error of the proxy before they reach the server. The server gives an upload 60 minutes to arrive, and any other request 5 minutes, as [Limits and failures](limits-and-failures.md) lists.
- The server has no limit on the number of open sockets, of subscriptions, or of requests a second. For a server that other people use, set such limits in the reverse proxy.
- The container runs as the user `node` (uid 1000), the file system is read only except the volumes and `/tmp`, all capabilities are dropped and the container can't gain privileges.
- A file that is uploaded is never trusted. ffmpeg runs without a shell and reads only files of known sound formats. When a job ends, also by a cancel, by the time limit, by a crash of the thread of the job or by a stop of the server, every program that the job started, such as ffmpeg, is ended.

## What the server contacts

Only the model addresses that are pinned in the code, each at one exact version with a fixed SHA-256, and only to download a model that is not yet in `MODELS_DIR`. The addresses are on `huggingface.co`, which redirects downloads to the storage hosts of Hugging Face, and [Models and licences](models-and-licences.md) lists them. A firewall that allows only some hosts outwards must allow `huggingface.co` and the hosts it redirects downloads to. The fingerprint of each model is what makes the redirect safe. Nothing else is contacted: not at start, not while jobs run.

The library onnxruntime-node contains telemetry that sends data to Microsoft. The server switches it off with `ORT_DISABLE_TELEMETRY=1` before the library loads, and the image sets the same variable. A sheet music job ends as `FAILED` if the telemetry is not off.

## Without Docker

You need Node 24.18.1 (see `.nvmrc`), git, and `ffmpeg` and `ffprobe` on the path of the process.

```sh
ONNXRUNTIME_NODE_INSTALL=skip npm ci
npm run build
PORT=4000 DATA_DIR=./data MODELS_DIR=./models NODE_ENV=production npm start
```

`ONNXRUNTIME_NODE_INSTALL=skip` keeps the install script of onnxruntime-node from downloading CUDA libraries that the server does not use. Without Docker there is no memory limit, and the image settings are absent. On Linux, set `MALLOC_MMAP_THRESHOLD_=131072`, as the image does, so that large blocks are given back when a job ends. On macOS, a process held about 2.5 GiB after a second recording and 1.5 GiB after a third, and that memory is reused by the next job and not added to. A recording of two minutes peaked at 1.7 to 1.9 GiB on macOS in the real tests of the repository.

## Update

```sh
git pull
docker compose up -d --build
```

The volumes stay, so the models are not downloaded again unless a new version pins another model. The server empties the folder for uploads and results when it starts: waiting and running jobs are lost, so update when no job is running.
