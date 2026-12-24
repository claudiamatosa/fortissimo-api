# Your first conversion

This guide converts one PDF of sheet music and one recording, with `curl`. Every conversion has the same four steps: upload the file, start a job, follow the job, read the result.

You need a running server (see [Host it yourself](hosting.md)), `curl`, a PDF of sheet music and a recording in a common format such as MP3, WAV, FLAC or M4A. The commands use `http://localhost:4000`: change it if your server is somewhere else. The examples use `jq`, a separate program for JSON, to read the responses. Without it, read the JSON by eye.

GraphQL requests are `POST` requests to `/graphql` with a JSON body that holds a `query` and, when the query has `$variables`, an object `variables`. You do not need to know more than that.

## If your server has an API key

When the server runs with `API_KEY`, every request must carry the header `Authorization: Bearer <key>`. Add this to every `curl` command below:

```sh
curl http://localhost:4000/graphql -H "Authorization: Bearer $API_KEY" -H 'content-type: application/json' -d '{"query":"{ limits { seconds files } }"}'
```

Without the header, or with a wrong key, the response is `401` with `{"error":"A valid API key is needed."}`. The commands below leave the header out, so that they are short.

## Look at the limits first

```graphql
{
  limits {
    seconds
    fileBytes
    files
    queue
    keepMinutes
  }
}
```

```sh
curl http://localhost:4000/graphql -H 'content-type: application/json' -d '{"query":"{ limits { seconds fileBytes files queue keepMinutes } }"}'
```

The response, with the defaults:

```json
{ "data": { "limits": { "seconds": 600, "fileBytes": 209715200, "files": 200, "queue": 10, "keepMinutes": 60 } } }
```

Music of up to `seconds` (10 minutes) can be converted. A file may have up to `fileBytes` bytes (200 MB), and a sheet music job takes up to `files` files or pages (200). Up to `queue` jobs may wait, and uploads and results are kept for `keepMinutes` minutes.

## Sheet music: a PDF

### 1. Upload the PDF

```sh
curl -F file=@sonata.pdf http://localhost:4000/files
```

The response is `201` with the ID of the upload:

```json
{ "id": "3f0c1d52-8b1e-4f43-9a52-6c1d0b7e2a10", "name": "sonata.pdf", "bytes": 482113 }
```

The field of the form must be named `file`, and each request carries one file. A PDF, PNG, JPEG or WebP is read. For a scan or photos, upload each page as a separate file, and give the IDs in the order of the pages in the next step.

An upload can be used by one job only, and an upload that no job takes is deleted after `keepMinutes` minutes.

### 2. Start the job

```graphql
mutation ($files: [ID!]!) {
  readSheetMusic(files: $files) {
    id
    state
  }
}
```

```sh
curl http://localhost:4000/graphql -H 'content-type: application/json' -d '{"query":"mutation($files: [ID!]!) { readSheetMusic(files: $files) { id state } }","variables":{"files":["3f0c1d52-8b1e-4f43-9a52-6c1d0b7e2a10"]}}'
```

```json
{ "data": { "readSheetMusic": { "id": "9d2b6c1e-47a0-4c53-b1de-2f6a8e30c4d7", "state": "RUNNING" } } }
```

Keep the `id` of the job. If another job runs, the state is `QUEUED` instead, and the job starts when the ones before it have ended.

### 3. Follow the job

Ask for the job again every few seconds:

```graphql
query ($id: ID!) {
  job(id: $id) {
    id
    state
    step
    fraction
    pages
    position
    failure
  }
}
```

```sh
curl http://localhost:4000/graphql -H 'content-type: application/json' -d '{"query":"query($id: ID!) { job(id: $id) { id state step fraction pages position failure } }","variables":{"id":"9d2b6c1e-47a0-4c53-b1de-2f6a8e30c4d7"}}'
```

A response while the job runs:

```json
{
  "data": {
    "job": {
      "id": "9d2b6c1e-47a0-4c53-b1de-2f6a8e30c4d7",
      "state": "RUNNING",
      "step": "READING",
      "fraction": 0.5,
      "pages": 2,
      "position": null,
      "failure": null
    }
  }
}
```

- `state` is `QUEUED`, `RUNNING`, `DONE`, `FAILED` or `CANCELLED`. The last three end the job.
- `step` and `fraction` show how far a running job has got. A sheet music job goes through `READING_TOOLS`, `PAGES`, `READING` and `WRITING`. `fraction` goes from 0 to 1 within the step.
- `position` is the place in line of a `QUEUED` job, where 1 starts next.
- `failure` holds the reason when `state` is `FAILED`. See [Limits and failures](limits-and-failures.md).
- The response is `{"data":{"job":null}}` when no job has the ID, for example because it ended more than `keepMinutes` minutes ago.

### Or follow it with a subscription

Instead of sending the query again and again, a program can subscribe, and the server sends the job each time something changes and once more when it ends. Subscriptions use the `graphql-ws` protocol over a web socket at `ws://localhost:4000/graphql`, so `curl` can't do it. This is a short example for Node, with the packages `graphql-ws` and `ws`:

```graphql
subscription ($id: ID!) {
  jobUpdated(id: $id) {
    state
    step
    fraction
    position
  }
}
```

```js
import { createClient } from 'graphql-ws';
import WebSocket from 'ws';

const client = createClient({
  url: 'ws://localhost:4000/graphql',
  webSocketImpl: WebSocket,
  // Only when the server has an API_KEY. A browser can't set a header on a socket, so the key goes here.
  connectionParams: { authorization: 'Bearer your-key' },
});

client.subscribe(
  {
    query: 'subscription($id: ID!) { jobUpdated(id: $id) { state step fraction position } }',
    variables: { id: '9d2b6c1e-47a0-4c53-b1de-2f6a8e30c4d7' },
  },
  {
    next: ({ data }) => console.log(data.jobUpdated),
    error: console.error,
    complete: () => client.dispose(),
  },
);
```

`complete` runs after the message with the state `DONE`, `FAILED` or `CANCELLED`. A server with a key closes the socket when the key is missing or wrong.

### 4. Read the result

When `state` is `DONE`, ask for the result. It is a union, so ask for `__typename` and use `... on SheetScore`:

```graphql
query ($id: ID!) {
  job(id: $id) {
    state
    result {
      __typename
      ... on SheetScore {
        title
        composer
        hardToRead
        movements {
          measure
          title
          key {
            tonic
            minor
          }
        }
        musicXml
      }
    }
  }
}
```

```sh
curl http://localhost:4000/graphql -H 'content-type: application/json' -d '{"query":"query($id: ID!) { job(id: $id) { state result { __typename ... on SheetScore { title composer hardToRead movements { measure title key { tonic minor } } musicXml } } } }","variables":{"id":"9d2b6c1e-47a0-4c53-b1de-2f6a8e30c4d7"}}'
```

```json
{
  "data": {
    "job": {
      "state": "DONE",
      "result": {
        "__typename": "SheetScore",
        "title": "Sonata in A",
        "composer": "A. Composer",
        "hardToRead": false,
        "movements": [{ "measure": 0, "title": null, "key": null }, { "measure": 8, "title": "II", "key": null }],
        "musicXml": "<?xml version=\"1.0\" encoding=\"UTF-8\"?><score-partwise version=\"4.0\">…"
      }
    }
  }
}
```

The values above are an example, and `musicXml` is shortened. `musicXml` is the whole score, which any notation program can open. To save it as a file:

```sh
curl http://localhost:4000/graphql -H 'content-type: application/json' -d '{"query":"query($id: ID!) { job(id: $id) { result { ... on SheetScore { musicXml } } } }","variables":{"id":"9d2b6c1e-47a0-4c53-b1de-2f6a8e30c4d7"}}' | jq -r .data.job.result.musicXml > sonata.musicxml
```

When `hardToRead` is `true`, a page had staff lines so close together that some notes may be wrong, so check the score against the pages. `movements` is empty when the piece has one movement and no headings were found.

## A recording

### 1. Upload the recording

```sh
curl -F file=@song.mp3 http://localhost:4000/files
```

```json
{ "id": "b71e5a90-2c3d-4e86-8f14-0a9d6c53e2b8", "name": "song.mp3", "bytes": 3412987 }
```

### 2. Start the job

```graphql
mutation ($file: ID!) {
  transcribeRecording(file: $file) {
    id
    state
  }
}
```

```sh
curl http://localhost:4000/graphql -H 'content-type: application/json' -d '{"query":"mutation($file: ID!) { transcribeRecording(file: $file) { id state } }","variables":{"file":"b71e5a90-2c3d-4e86-8f14-0a9d6c53e2b8"}}'
```

```json
{ "data": { "transcribeRecording": { "id": "e4a8f3d6-1b92-4d07-a5c1-7f20b9e86d35", "state": "RUNNING" } } }
```

### 3. Follow the job

Use the same query as for sheet music, with the new ID. A recording goes through the steps `TOOLS`, `SEPARATE`, `NOTES` and `SCORE`:

```sh
curl http://localhost:4000/graphql -H 'content-type: application/json' -d '{"query":"query($id: ID!) { job(id: $id) { id state step fraction position failure } }","variables":{"id":"e4a8f3d6-1b92-4d07-a5c1-7f20b9e86d35"}}'
```

```json
{
  "data": {
    "job": {
      "id": "e4a8f3d6-1b92-4d07-a5c1-7f20b9e86d35",
      "state": "RUNNING",
      "step": "SEPARATE",
      "fraction": 0.42,
      "position": null,
      "failure": null
    }
  }
}
```

A recording of two minutes took 161 to 172 seconds on the machine where this was measured. The subscription works in the same way as for sheet music.

### 4. Read the result

The score of a recording is written for a violin at a level. The `level` argument of `musicXml` takes `BEGINNER` (the default), `INTERMEDIATE` or `EXPERT`:

- `BEGINNER` is the simplest score. The highest note is MIDI 83, and short notes are joined into longer ones.
- `INTERMEDIATE` has the highest note at MIDI 88 and a finer rhythm.
- `EXPERT` is the fullest score. The highest note is MIDI 96, and the rhythm is the finest.

All three levels can be read from one job, and the score of each is worked out when it is requested:

```graphql
query ($id: ID!) {
  job(id: $id) {
    state
    result {
      __typename
      ... on RecordingScore {
        notes {
          start
          end
          midi
        }
        beats {
          beats
          beatsPerBar
          bpm
        }
        backingUrl
        beginner: musicXml(level: BEGINNER)
        intermediate: musicXml(level: INTERMEDIATE)
        expert: musicXml(level: EXPERT)
      }
    }
  }
}
```

```sh
curl http://localhost:4000/graphql -H 'content-type: application/json' -d '{"query":"query($id: ID!) { job(id: $id) { state result { __typename ... on RecordingScore { notes { start end midi } beats { beats beatsPerBar bpm } backingUrl beginner: musicXml(level: BEGINNER) intermediate: musicXml(level: INTERMEDIATE) expert: musicXml(level: EXPERT) } } } }","variables":{"id":"e4a8f3d6-1b92-4d07-a5c1-7f20b9e86d35"}}'
```

```json
{
  "data": {
    "job": {
      "state": "DONE",
      "result": {
        "__typename": "RecordingScore",
        "notes": [{ "start": 0, "end": 0.5, "midi": 64 }, { "start": 0.5, "end": 1, "midi": 66 }],
        "beats": { "beats": [0, 0.5, 1, 1.5], "beatsPerBar": 4, "bpm": 120 },
        "backingUrl": "/files/5c0e7b14-93a6-4f2d-8e51-d1b3a6f09c72",
        "beginner": "<?xml version=\"1.0\" encoding=\"UTF-8\"?><score-partwise version=\"4.0\">…",
        "intermediate": "<?xml …",
        "expert": "<?xml …"
      }
    }
  }
}
```

The values are an example, and the lists and the XML are shortened. `start` and `end` are in seconds from the start of the recording, `midi` is the pitch where 60 is middle C, and `beats` holds the time of every beat. To save the score of one level:

```sh
curl http://localhost:4000/graphql -H 'content-type: application/json' -d '{"query":"query($id: ID!) { job(id: $id) { result { ... on RecordingScore { musicXml(level: INTERMEDIATE) } } } }","variables":{"id":"e4a8f3d6-1b92-4d07-a5c1-7f20b9e86d35"}}' | jq -r .data.job.result.musicXml > song.musicxml
```

### 5. Download the backing track

`backingUrl` is a path on the server. It holds the recording without the voice, as a WAV file:

```sh
curl -o backing.wav http://localhost:4000/files/5c0e7b14-93a6-4f2d-8e51-d1b3a6f09c72
```

The file is deleted with the job, `keepMinutes` minutes after the job ends, so download it before then. The response is `404` for an ID that does not exist, for a file that is deleted and for the ID of an upload: only what a job made can be downloaded.

## Stop a job

```graphql
mutation ($id: ID!) {
  cancelJob(id: $id) {
    id
    state
  }
}
```

```sh
curl http://localhost:4000/graphql -H 'content-type: application/json' -d '{"query":"mutation($id: ID!) { cancelJob(id: $id) { id state } }","variables":{"id":"e4a8f3d6-1b92-4d07-a5c1-7f20b9e86d35"}}'
```

A job that waits or runs ends with the state `CANCELLED`, and the next job starts. A job that has ended is returned as it is.

## When something fails

- A request that is wrong, such as an unknown file ID or a full line, is a GraphQL error in the `errors` list, with a `code` in `extensions`.
- A job that starts and then can't finish is not an error: it has the state `FAILED` and a `failure`, and the files of the upload are deleted. Upload the file again to try again.

[Limits and failures](limits-and-failures.md) lists every code and every reason, with what to try.
