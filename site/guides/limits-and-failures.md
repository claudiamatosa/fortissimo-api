# Limits and failures

This guide lists what the server limits, what each response means when something goes wrong, and what each failure reason of a job means and what to try. There are three places where a problem shows:

1. The HTTP status of a request, for uploads and downloads.
2. An entry in the `errors` list of a GraphQL response, for a request that is wrong.
3. A job with the state `FAILED` and a `failure`, for a job that started and could not finish.

## Limits

Read the live values of your server with the query `{ limits { seconds fileBytes files queue keepMinutes waitingBytes } }`.

| Limit                                                                                | Value                                              | What happens when it is passed                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------ | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Length of the music                                                                  | 10 minutes (600 seconds)                           | The job ends as `FAILED` with `TOO_LONG`.                                                                                                                                                                                                                       |
| Size of a file                                                                       | 200 MB (209,715,200 bytes)                         | The upload is refused with `413`.                                                                                                                                                                                                                               |
| Files or pages of one sheet music job                                                | 200                                                | More than 200 IDs: the error `TOO_MANY_FILES`. More than 200 pages in the files: `FAILED` with `TOO_LARGE`.                                                                                                                                                     |
| Size of all the files of one sheet music job                                         | 200 MB together                                    | The job ends as `FAILED` with `TOO_LARGE`. The files are held in memory while they are read.                                                                                                                                                                    |
| Uploads that wait for a job                                                          | 200                                                | The upload is refused with `429`.                                                                                                                                                                                                                               |
| Bytes of the uploads of waiting and running jobs, and of uploads that wait for a job | `MAX_WAITING_BYTES`, 2 GiB by default              | The upload is refused with `507`, and the part that arrived is deleted.                                                                                                                                                                                         |
| Jobs that wait in line                                                               | `MAX_QUEUE`, 10 by default                         | The error `QUEUE_FULL`.                                                                                                                                                                                                                                         |
| Time that one job may run                                                            | `MAX_JOB_MINUTES`, 120 by default                  | The job ends as `FAILED` with `FAILED`, and the next job starts.                                                                                                                                                                                                |
| Time that things are kept                                                            | `KEEP_MINUTES`, 60 by default                      | An upload that no job has taken is deleted. A finished job, the result and the backing track are deleted. Asking for the job then returns `null`.                                                                                                               |
| Time that an upload may take to arrive                                               | 60 minutes                                         | The upload ends with `408`, and the part that arrived is deleted. 200 MB in 60 minutes needs about 0.5 Mbit/s.                                                                                                                                                  |
| Time that any other request may take to arrive                                       | 5 minutes after the headers, which have 60 seconds | The request ends with `408`.                                                                                                                                                                                                                                    |
| Aliases of one field in one GraphQL request                                          | 30 aliases, counted with every fragment in place   | The request is refused with `GRAPHQL_VALIDATION_FAILED` and the status `400`. Over the socket, the operation ends with an error with the same message. Each alias is a copy of the field in the response, and without aliases equal fields are merged into one. |
| Size of a GraphQL request                                                            | 100 kB                                             | The request is refused with `413`.                                                                                                                                                                                                                              |

An upload is used by one job only. When the job ends, whether it is `DONE`, `FAILED` or `CANCELLED`, the uploads of the job are deleted, so upload the files again to try again.

## HTTP statuses

These are the statuses of `POST /files`, `GET /files/:id` and `POST /graphql`.

| Status | Where                                                     | Meaning and what to do                                                                                                                                                                                                                                                                                                                                                                         |
| ------ | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `201`  | `POST /files`                                             | The file is stored. The body holds `id`, `name` and `bytes`. Use the `id` in a mutation.                                                                                                                                                                                                                                                                                                       |
| `400`  | `POST /files`                                             | The request is not `multipart/form-data`, the form has no field named `file`, the form is not valid, or the file could not be read. Send the file as `-F file=@name.pdf`.                                                                                                                                                                                                                      |
| `400`  | `POST /graphql`                                           | The request is not valid GraphQL (`GRAPHQL_PARSE_FAILED` or `GRAPHQL_VALIDATION_FAILED`, also for more than 30 aliases of one field), or it is blocked by the CSRF protection of Apollo Server (`BAD_REQUEST`). Send a `POST` with the header `content-type: application/json`.                                                                                                                |
| `401`  | every route                                               | `API_KEY` is set, and the request has no header `Authorization: Bearer <key>`, or the key is wrong. The response carries `WWW-Authenticate: Bearer`.                                                                                                                                                                                                                                           |
| `403`  | web socket at `/graphql`, `POST /files`, `GET /files/:id` | The handshake or the request of a web page with an origin that is not in `ALLOWED_ORIGINS` and is not the host of the request. Add the origin to `ALLOWED_ORIGINS`. Programs that send no origin are not affected.                                                                                                                                                                             |
| `404`  | `GET /files/:id`, any other path                          | No file has the ID, the file is deleted, or the ID is that of an upload. Only the backing track of a finished job can be downloaded. For a path that is not a route of the server, the body is `{"error":"There is no such route."}`.                                                                                                                                                          |
| `408`  | every route                                               | The request did not arrive whole in time: 60 minutes for an upload that has passed the checks of the origin and the key, 5 minutes for any other request. The connection is closed. A response that is sent before the body has arrived, such as `401`, `403` or `413`, carries `Connection: close`, and the connection is closed after it. Upload over a faster line, or send a smaller file. |
| `413`  | `POST /files`                                             | The file is larger than 200 MB. Split the sheet music into several files, or make the recording shorter.                                                                                                                                                                                                                                                                                       |
| `413`  | `POST /graphql`                                           | The body of the request is larger than 100 kB.                                                                                                                                                                                                                                                                                                                                                 |
| `429`  | `POST /files`                                             | 200 uploads are already waiting for a job. The response carries `Connection: close`. Wait for jobs to take them, or until `KEEP_MINUTES` has passed, and try again.                                                                                                                                                                                                                            |
| `507`  | `POST /files`                                             | The uploads that wait for a job or are used by a job that has not ended already hold `MAX_WAITING_BYTES` bytes, or this one would pass it. The response carries `Connection: close`. Wait for jobs to end, or until `KEEP_MINUTES` has passed, and try again.                                                                                                                                  |
| `500`  | any route                                                 | A fault of the server outside GraphQL. The body is `{"error":"Something went wrong."}`. Read the log with `docker compose logs api`.                                                                                                                                                                                                                                                           |

On the subscription socket, a key that is missing or wrong does not give a status: the connection is closed with the close code `4403` (`Forbidden`) of `graphql-ws`. A missing key is never a GraphQL error.

A `4xx` status that these rows do not list comes from the web framework, for example for a body that is not JSON, and has the body `{"error":"The request cannot be read."}`.

## GraphQL error codes

A wrong request is an entry in the `errors` list, and the `code` is in `extensions`. The `data` of the field is `null`. The server raises these codes:

| Code             | When                                                                                                                                                                                                                        | What to do                                                                                                                   |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `FILE_NOT_FOUND` | An ID in `file` or `files` belongs to no upload, the upload was deleted after `KEEP_MINUTES`, the ID appears twice in one list, the ID is that of a result such as a backing track, or the upload is used by a job already. | Upload the file again and use the new ID. Start one job for each upload.                                                     |
| `QUEUE_FULL`     | `MAX_QUEUE` jobs are already waiting.                                                                                                                                                                                       | Wait for a job to end and send the request again. The upload stays, so use the same ID.                                      |
| `TOO_MANY_FILES` | `readSheetMusic` got more than 200 IDs.                                                                                                                                                                                     | Send at most 200 files or pages.                                                                                             |
| `JOB_NOT_FOUND`  | `cancelJob` got an ID that no job has, or the job was deleted.                                                                                                                                                              | Check the ID. The query `job` does not raise this code: it returns `null`.                                                   |
| `BAD_USER_INPUT` | `readSheetMusic` got an empty list of IDs, or a variable has the wrong type.                                                                                                                                                | Send at least one ID, of the type that the [reference](https://claudiamatosa.github.io/fortissimo-api/reference.html) shows. |

Apollo Server adds other codes for requests that can't be run, such as `GRAPHQL_PARSE_FAILED` and `GRAPHQL_VALIDATION_FAILED` (status `400`), and `INTERNAL_SERVER_ERROR` for a fault of the server. Unless `NODE_ENV` is `production`, an error also holds a `stacktrace`.

## Failure reasons

A job with the state `FAILED` has one of these reasons in `failure`. A failed job is not a GraphQL error. For every reason, the files of the upload are deleted, so upload them again after you have made a change.

### `UNSUPPORTED`

A recording could not be read as sound. ffprobe or ffmpeg could not read the file, the file has no sound, the file is not in a known sound format (MP3, WAV, FLAC, Ogg, AAC, MP4, M4A, 3GP, Matroska, WebM, AIFF, CAF, ASF or AMR), or decoding took more than two minutes. A playlist or a list of files, such as `.m3u`, is refused as `UNSUPPORTED` too, because the server reads only sound containers.

Try: play the file in a player first. Then convert it, for example with `ffmpeg -i input.xyz output.wav`, and upload the result.

### `DOWNLOAD`

A model for recordings could not be downloaded, did not have the expected size, or did not match the expected SHA-256 fingerprint. The cause is usually that the server can't reach `huggingface.co` or the hosts it redirects downloads to, or that the disk for `MODELS_DIR` is full or can't be written. A part of a download is never used.

Try: run `docker compose logs api`, where the line of the job has the cause, and check that the container can reach `huggingface.co` and the hosts it redirects downloads to, and has room in the volume `fortissimo-api_models`. Then upload the file again. If the fingerprint is wrong again, the file at the address is not the pinned one: see [Models and licences](models-and-licences.md).

### `NO_MELODY`

The voice was separated, but fewer than 8 notes were detected, which is too few for a melody.

Try: a recording in which the melody is sung or played clearly and for longer, with less noise.

### `NO_MUSIC`

No music was found in the pages: no part, or no notes of the violin, were read from them.

Try: a sharper scan or a PDF made from the score itself, with the pages straight and the music in black on white. Check that the file is sheet music and not text or a picture of something else.

### `TIME_SIGNATURE`

A time signature that can't be written was read. The lower number must be 1, 2, 4, 8, 16 or 32, and the upper number must be a whole number from 1 to 32. A time signature that is misread from a page often causes this.

Try: a scan of better quality, or a version of the piece without the page that holds the unusual time signature.

### `NO_BEAT`

No steady beat could be worked out from the recording, so the notes can't be put into bars.

Try: a recording with a clear pulse, such as one made with a metronome or with an accompaniment, and without long stretches that have no beat.

### `UNREADABLE`

A file of sheet music could not be opened or read. The PDF is damaged or is not a PDF, a page can't be drawn, a picture is not a PNG, JPEG or WebP or can't be opened, the file is empty, or the music that was read is not a valid score.

Try: open the file in a viewer first. Export the PDF again, or upload pictures of the pages in PNG or JPEG.

### `TOO_LONG`

The music is longer than 10 minutes (600 seconds). For a recording, decoding stops as soon as the sound passes the limit, whatever length the file gives. For sheet music, reading stops as soon as the pages read so far add up to more than 10 minutes at 96 quarter notes a minute, which is the tempo that is used when a page has none.

Try: cut the recording into parts of less than 10 minutes, for example with `ffmpeg -i input.mp3 -t 540 part1.mp3`, and convert each part. For sheet music, send a part of the pages.

### `SOUND`

Not returned by this server today: a file with sound that can't be decoded ends as `UNSUPPORTED`. The value is listed because it is a reason of fortissimo-core. A program that reads `failure` should still handle it.

### `READING_DOWNLOAD`

A model for reading sheet music could not be downloaded, did not have the expected size, or did not match the expected SHA-256 fingerprint, or it could not be started by the reader.

Try: the same as for `DOWNLOAD`, and look at the volume `fortissimo-api_models`.

### `TOO_LARGE`

A sheet music job is over a limit: more than 200 files or pages, a file larger than 200 MB, files that add up to more than 200 MB, or a picture that is too large to be read.

Try: send fewer pages at a time, or save the pages at a lower resolution, and send them again.

### `FAILED`

Something else went wrong. This is the reason for a fault of the server and not of the file: the server ran out of memory while it read the pages, a file of an upload could not be opened because of the permissions or the disk (the line of the job in the log has the error code), a thread of the job ended before it sent a result, the job ran longer than `MAX_JOB_MINUTES`, a program such as ffmpeg is missing, can't be started or was ended by the system, or the telemetry of onnxruntime-node is not off.

Try: read the log with `docker compose logs api`, check that the container has the 4 GiB of memory that the longest recordings take (see [Host it yourself](hosting.md)), and send the file again. If the line of the job in the log names `MAX_JOB_MINUTES`, raise `MAX_JOB_MINUTES` or send less music at a time. If it fails again with the same file, shorten the recording or send fewer pages.
