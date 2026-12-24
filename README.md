# fortissimo-api

Turn a recording or a PDF of sheet music into music notation that other programs can open.

fortissimo-api is an Apollo GraphQL API designed for self-hosting [fortissimo](https://github.com/claudiamatosa/fortissimo).

| You send                              | You get                                                                                  |
| ------------------------------------- | ---------------------------------------------------------------------------------------- |
| A recording, up to 10 minutes long    | The melody as MusicXML at three levels, the beats, and a backing track without the voice |
| Sheet music, as PDFs, scans or photos | One MusicXML score with the title, the composer and the movements                        |

MusicXML is a common format for sheet music, which notation programs such as MuseScore can open.

## Start the server

You need Docker 25 or later, and a computer with at least 8 GiB of memory.

```sh
git clone https://github.com/claudiamatosa/fortissimo-api.git
cd fortissimo-api
docker compose up -d --build
```

After about 10 seconds, check that the server responds:

```sh
curl http://localhost:4000/graphql -H 'content-type: application/json' -d '{"query":"{ limits { seconds files } }"}'
```

The first job of each kind takes longer, because the models are downloaded then (271 MB in all).

Only your own computer can reach the server at first. Before you open it to a network, set an `API_KEY` and read [Keep it safe](site/guides/hosting.md#keep-it-safe).

## Convert something

1. Upload a file: `curl -F file=@sonata.pdf http://localhost:4000/files`. The response holds an ID.
2. Start a job with that ID: `readSheetMusic` for sheet music, or `transcribeRecording` for a recording.
3. Ask for the `job` until the state is `DONE`, then read the result.

[Your first conversion](site/guides/first-conversion.md) shows every request, ready to copy.

## Read more

- [Host it yourself](site/guides/hosting.md): settings, memory, disk and safety
- [Your first conversion](site/guides/first-conversion.md): from a file to a score, step by step
- [Limits and failures](site/guides/limits-and-failures.md): what is refused, and what to try
- [Models and licences](site/guides/models-and-licences.md): where the models come from
- [Schema reference](https://claudiamatosa.github.io/fortissimo-api/reference.html): every query, mutation and type

The guides are also on the [documentation site](https://claudiamatosa.github.io/fortissimo-api/).

## Work on the code

You need Node 24.18.1, and ffmpeg for the tests and for real conversions.

```sh
npm ci
npm run dev   # starts the server, and restarts it on changes
npm test      # unit tests
```

[Development](docs/development.md) has the other commands and the tests with real music. [Container](docs/container.md) has the details of the Docker image and the measurements.

## Licence

The code is under the [AGPL-3.0](LICENSE) (AGPL-3.0-only). The models have separate licences.

**Check before commercial use:** the model that separates the voice, SCNet small, was trained on music offered "for educational purposes only". Whether those terms reach a trained model is not settled. See [Models and licences](site/guides/models-and-licences.md#scnet).
