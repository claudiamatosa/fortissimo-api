import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { type Config, readConfig } from '../../src/config.ts';
import { createServer } from '../../src/server.ts';

type Parts = NonNullable<Parameters<typeof createServer>[1]>;

export interface TestServer {
  url: string;
  /** The folder of uploads and results, so that a test can read what is left on disk. */
  dataDir: string;
  close(): Promise<void>;
}

const root = join(import.meta.dirname, '../../.tmp');
const running: TestServer[] = [];

/** A server on a free port, with stand-in engines and a temporary folder that is removed when it closes. */
export async function startServer(overrides: Partial<Config> = {}, parts: Parts = {}): Promise<TestServer> {
  await mkdir(root, { recursive: true });
  const dataDir = await mkdtemp(join(root, 'e2e-'));
  const config = { ...readConfig({ PORT: '0', ENGINE: 'stand-in', DATA_DIR: dataDir }), ...overrides };
  const server = await createServer(config, { host: '127.0.0.1', ...parts });
  const test: TestServer = {
    url: server.url,
    dataDir,
    async close() {
      const index = running.indexOf(test);
      if (index >= 0) running.splice(index, 1);
      await server.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
  running.push(test);
  return test;
}

/** Closes every server that a test left open. Call it from `afterEach`. */
export async function closeServers(): Promise<void> {
  await Promise.all([...running].map((server) => server.close()));
}

export interface GraphQLResult {
  // biome-ignore lint/suspicious/noExplicitAny: the shape depends on the query that a test sends
  data?: any;
  errors?: { message: string; extensions?: { code?: string; stacktrace?: unknown } }[];
}

export async function graphql(
  url: string,
  query: string,
  variables: Record<string, unknown> = {},
  headers: Record<string, string> = {},
  operationName?: string,
): Promise<GraphQLResult> {
  const response = await fetch(`${url}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ query, variables, operationName }),
  });
  return (await response.json()) as GraphQLResult;
}

export async function upload(
  url: string,
  name: string,
  content: BlobPart = 'sound',
  headers: Record<string, string> = {},
): Promise<Response> {
  const form = new FormData();
  form.set('file', new Blob([content]), name);
  return fetch(`${url}/files`, { method: 'POST', body: form, headers });
}

/** Uploads a file and returns the ID. */
export async function uploaded(url: string, name: string): Promise<string> {
  const response = await upload(url, name);
  if (response.status !== 201) throw new Error(`The upload ended with the status ${response.status}`);
  return ((await response.json()) as { id: string }).id;
}

export const JOB_FIELDS = 'id state step fraction pages position failure';

/** Starts a recording job and returns the ID. */
export async function transcribe(url: string, name: string): Promise<string> {
  const file = await uploaded(url, name);
  const { data, errors } = await graphql(url, 'mutation($file: ID!) { transcribeRecording(file: $file) { id } }', {
    file,
  });
  if (errors) throw new Error(errors[0].message);
  return data.transcribeRecording.id;
}

/** Sends the query for the job again and again until the job has one of the states, or fails after `timeoutMs`. */
export async function waitForState(
  url: string,
  id: string,
  states: string[],
  extra = '',
  timeoutMs = 20_000,
  // biome-ignore lint/suspicious/noExplicitAny: the shape depends on the fields in the query of a test
): Promise<any> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const { data } = await graphql(url, `query($id: ID!) { job(id: $id) { ${JOB_FIELDS} ${extra} } }`, { id });
    if (states.includes(data?.job?.state)) return data.job;
    if (Date.now() > until) throw new Error(`Job ${id} is ${data?.job?.state}, not ${states.join(' or ')}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
