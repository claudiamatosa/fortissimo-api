// Starts the image that CI built, with the stand-ins, and sends one upload and one job to it as a client would, so
// that a wrong path in dist (the schema folder, the file of the thread) fails CI. Usage: node .github/smoke.mjs <image>
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const image = process.argv[2] ?? 'fortissimo-api:ci';
const name = 'fortissimo-api-smoke';
const url = 'http://127.0.0.1:4000';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, done, seconds = 60) {
  for (let i = 0; i < seconds * 2; i++) {
    const value = await done();
    if (value) return value;
    await pause(500);
  }
  throw new Error(`${what} did not happen within ${seconds} seconds.`);
}

async function graphql(query, variables = {}) {
  const response = await fetch(`${url}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const body = await response.json();
  if (body.errors) throw new Error(JSON.stringify(body.errors));
  return body.data;
}

docker('run', '-d', '--name', name, '-e', 'ENGINE=stand-in', '-p', '127.0.0.1:4000:4000', image);
try {
  await until('healthy', () => docker('inspect', '-f', '{{.State.Health.Status}}', name) === 'healthy');

  const form = new FormData();
  form.set('file', new Blob([readFileSync('src/engines/fixtures/tone.mp3')]), 'tone.mp3');
  const uploaded = await fetch(`${url}/files`, { method: 'POST', body: form });
  if (uploaded.status !== 201) throw new Error(`The upload ended with the status ${uploaded.status}.`);
  const { id: file } = await uploaded.json();

  const { transcribeRecording } = await graphql('mutation($file: ID!) { transcribeRecording(file: $file) { id } }', {
    file,
  });
  const job = await until('DONE', async () => {
    const data = await graphql(
      'query($id: ID!) { job(id: $id) { state result { ... on RecordingScore { backingUrl musicXml } } } }',
      { id: transcribeRecording.id },
    );
    if (data.job.state === 'FAILED' || data.job.state === 'CANCELLED') throw new Error(`The job is ${data.job.state}.`);
    return data.job.state === 'DONE' ? data.job : undefined;
  });
  if (!job.result.musicXml.includes('<score-partwise')) throw new Error('The result has no MusicXML.');

  const backing = await fetch(`${url}${job.result.backingUrl}`);
  if (backing.status !== 200 || backing.headers.get('content-type') !== 'audio/wav') {
    throw new Error(`The backing track ended with the status ${backing.status}.`);
  }
  console.log('The container is healthy, and an upload and a job ended as DONE.');
} finally {
  console.log(docker('logs', name));
  docker('rm', '-f', name);
}
