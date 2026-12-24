import { once } from 'node:events';
import { chmod, readdir } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { createClient } from 'graphql-ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { readConfig } from '../../src/config.ts';
import { MOST_ALIASES } from '../../src/graph/aliasLimit.ts';
import { captureLog } from '../../src/test/log.ts';
import { closeServers, graphql, startServer, upload } from './server.ts';

afterEach(closeServers);

const KEY = 'a-long-secret-key';
const bearer = (key: string) => ({ authorization: `Bearer ${key}` });
const LIMITS = '{ limits { seconds } }';

/** Subscribes over the socket and resolves when it completes, or rejects when the server closes it. */
function subscribe(url: string, authorization?: string): Promise<void> {
  const client = createClient({
    url: `${url.replace('http', 'ws')}/graphql`,
    webSocketImpl: WebSocket,
    retryAttempts: 0,
    connectionParams: authorization === undefined ? {} : { authorization },
  });
  return new Promise<void>((resolve, reject) => {
    client.subscribe(
      { query: 'subscription { jobUpdated(id: "nothing") { id } }' },
      { next: () => {}, error: reject, complete: resolve },
    );
  }).finally(() => client.dispose());
}

function send(url: string, method: string, path: string, headers: Record<string, string>) {
  const { hostname, port } = new URL(url);
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    request({ hostname, port, path, method, headers }, (response) => {
      let body = '';
      response.on('data', (chunk) => {
        body += chunk;
      });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    })
      .on('error', reject)
      .end();
  });
}

describe('with an API key', () => {
  it.each([
    ['no key', undefined],
    ['a wrong key', 'a-wrong-secret-key'],
    ['a key of another length', 'x'],
    ['an empty key', ''],
  ])('POST /files responds with 401 to %s', async (_name, key) => {
    const { url, dataDir } = await startServer({ apiKey: KEY });

    const response = await upload(url, 'song.mp3', 'sound', key === undefined ? {} : bearer(key));

    expect(response.status).toBe(401);
    expect(await readdir(`${dataDir}/files`)).toEqual([]);
  });

  it('POST /files works with the key', async () => {
    const { url } = await startServer({ apiKey: KEY });

    expect((await upload(url, 'song.mp3', 'sound', bearer(KEY))).status).toBe(201);
  });

  it('responds with 401 to a key that is not a Bearer token', async () => {
    const { url } = await startServer({ apiKey: KEY });

    const response = await upload(url, 'song.mp3', 'sound', { authorization: KEY });

    expect(response.status).toBe(401);
  });

  it('GET /files/:id responds with 401 without the key and with 404 with it', async () => {
    const { url } = await startServer({ apiKey: KEY });

    expect((await fetch(`${url}/files/abc`)).status).toBe(401);
    expect((await fetch(`${url}/files/abc`, { headers: bearer(KEY) })).status).toBe(404);
  });

  it('POST /graphql responds with 401 without the key and works with it', async () => {
    const { url } = await startServer({ apiKey: KEY });

    const refused = await fetch(`${url}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: LIMITS }),
    });
    expect(refused.status).toBe(401);
    expect(await refused.text()).not.toContain('600');
    expect(await graphql(url, LIMITS, {}, bearer(KEY))).toEqual({ data: { limits: { seconds: 600 } } });
  });

  it('GET /graphql responds with 401 without the key', async () => {
    const { url } = await startServer({ apiKey: KEY });

    const response = await fetch(`${url}/graphql?query=${encodeURIComponent(LIMITS)}`, {
      headers: { 'apollo-require-preflight': 'true' },
    });

    expect(response.status).toBe(401);
  });

  it('the socket is closed without the key and works with it', async () => {
    const { url } = await startServer({ apiKey: KEY });

    // 4403 is the close code Forbidden of graphql-ws (see the guide Limits and failures).
    await expect(subscribe(url)).rejects.toMatchObject({ code: 4403 });
    await expect(subscribe(url, 'Bearer a-wrong-secret-key')).rejects.toMatchObject({ code: 4403 });
    await expect(subscribe(url, `Bearer ${KEY}`)).resolves.toBeUndefined();
  });
});

describe('without an API key', () => {
  it('every route is open', async () => {
    const { url } = await startServer();

    expect((await upload(url, 'song.mp3')).status).toBe(201);
    expect(await graphql(url, LIMITS)).toEqual({ data: { limits: { seconds: 600 } } });
    await expect(subscribe(url)).resolves.toBeUndefined();
  });
});

describe('ALLOWED_ORIGINS', () => {
  it('gives the CORS header to a listed origin and not to another', async () => {
    const { url } = await startServer({ allowedOrigins: ['https://app.example'] });

    const listed = await send(url, 'POST', '/graphql', { origin: 'https://app.example' });
    const other = await send(url, 'POST', '/graphql', { origin: 'https://evil.example' });

    expect(listed.headers['access-control-allow-origin']).toBe('https://app.example');
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('responds to a preflight request of a listed origin without the key', async () => {
    const { url } = await startServer({ allowedOrigins: ['https://app.example'], apiKey: KEY });
    const headers = {
      origin: 'https://app.example',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'authorization,content-type',
    };

    const listed = await send(url, 'OPTIONS', '/graphql', headers);
    const other = await send(url, 'OPTIONS', '/graphql', { ...headers, origin: 'https://evil.example' });

    expect(listed.status).toBe(204);
    expect(listed.headers['access-control-allow-origin']).toBe('https://app.example');
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('gives no origin the header when none is listed', async () => {
    const { url } = await startServer();

    const response = await send(url, 'POST', '/graphql', { origin: 'https://app.example' });

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('the origin of the socket', () => {
  /** Opens a socket with these headers and returns how the handshake ended. */
  function open(url: string, headers: Record<string, string>): Promise<string> {
    const socket = new WebSocket(`${url.replace('http', 'ws')}/graphql`, 'graphql-transport-ws', { headers });
    return new Promise((resolve) => {
      socket.on('open', () => {
        socket.close();
        resolve('open');
      });
      socket.on('unexpected-response', (_request, response) => {
        resolve(`refused ${response.statusCode}`);
        socket.terminate();
      });
      socket.on('error', () => {});
    });
  }
  const allowed = ['https://app.example'];

  it('accepts a request without Origin, which is a program and not a browser', async () => {
    const { url } = await startServer({ allowedOrigins: allowed });

    expect(await open(url, {})).toBe('open');
  });

  it('accepts a listed origin', async () => {
    const { url } = await startServer({ allowedOrigins: allowed });

    expect(await open(url, { origin: 'https://app.example' })).toBe('open');
  });

  it('responds with 403 to another origin at the handshake', async () => {
    const { url } = await startServer({ allowedOrigins: allowed });

    expect(await open(url, { origin: 'https://evil.example' })).toBe('refused 403');
  });

  it('responds with 403 to another origin when an API key is set, even with the key in the headers', async () => {
    const { url } = await startServer({ allowedOrigins: allowed, apiKey: KEY });

    expect(await open(url, { origin: 'https://evil.example' })).toBe('refused 403');
    expect(await open(url, { origin: 'https://evil.example', ...bearer(KEY) })).toBe('refused 403');
  });

  it('accepts the origin of the server, and still responds with 403 to another origin', async () => {
    const { url } = await startServer();

    expect(await open(url, { origin: url })).toBe('open');
    expect(await open(url, { origin: 'https://evil.example' })).toBe('refused 403');
    expect(await open(url, { origin: `https://${new URL(url).host}` })).toBe('open');
  });

  it('responds with 403 to every origin when none is listed, and accepts a request without Origin', async () => {
    const { url } = await startServer();

    expect(await open(url, { origin: 'https://app.example' })).toBe('refused 403');
    expect(await open(url, {})).toBe('open');
  });
});

describe('the origin of a request for /files', () => {
  const allowed = ['https://app.example'];

  it.each([
    ['none is listed', []],
    ['another is listed', allowed],
  ])('responds with 403 to an upload from a page of another site when %s, and stores nothing', async (_name, list) => {
    const { url, dataDir } = await startServer({ allowedOrigins: list });

    const response = await upload(url, 'song.mp3', 'sound', { origin: 'https://evil.example' });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: expect.any(String) });
    expect(await readdir(`${dataDir}/files`)).toEqual([]);
  });

  it('responds with 403 to an upload from another site also when the key is right', async () => {
    const { url, dataDir } = await startServer({ allowedOrigins: allowed, apiKey: KEY });

    const response = await upload(url, 'song.mp3', 'sound', { origin: 'https://evil.example', ...bearer(KEY) });

    expect(response.status).toBe(403);
    expect(await readdir(`${dataDir}/files`)).toEqual([]);
  });

  it('stores an upload from a listed origin, from the origin of the server and without Origin', async () => {
    const { url } = await startServer({ allowedOrigins: allowed });

    expect((await upload(url, 'a.mp3', 'sound', { origin: 'https://app.example' })).status).toBe(201);
    expect((await upload(url, 'b.mp3', 'sound', { origin: url })).status).toBe(201);
    expect((await upload(url, 'c.mp3')).status).toBe(201);
  });

  it('responds with 403 to a download from another site, and serves a listed origin', async () => {
    const { url } = await startServer({ allowedOrigins: allowed });
    const id = '3f1c0f0e-0000-4000-8000-000000000000';

    expect((await send(url, 'GET', `/files/${id}`, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await send(url, 'GET', `/files/${id}`, { origin: 'https://app.example' })).status).toBe(404);
    expect((await send(url, 'GET', `/files/${id}`, {})).status).toBe(404);
  });
});

describe('in production', () => {
  const INTROSPECTION = '{ __schema { queryType { name } } }';

  it('serves the schema to an introspection query, over HTTP and over the socket, with the sandbox off', async () => {
    const before = process.env.NODE_ENV;
    // Apollo Server reads NODE_ENV when it is made, as in the image.
    process.env.NODE_ENV = 'production';
    let url: string;
    try {
      ({ url } = await startServer({ sandbox: readConfig({ NODE_ENV: 'production' }).sandbox }));
    } finally {
      process.env.NODE_ENV = before;
    }

    expect(await graphql(url, INTROSPECTION)).toEqual({ data: { __schema: { queryType: { name: 'Query' } } } });
    const client = createClient({
      url: `${url.replace('http', 'ws')}/graphql`,
      webSocketImpl: WebSocket,
      retryAttempts: 0,
    });
    const overSocket = await new Promise((resolve, reject) => {
      client.subscribe({ query: INTROSPECTION }, { next: resolve, error: reject, complete: () => {} });
    });
    await client.dispose();
    expect(overSocket).toEqual({ data: { __schema: { queryType: { name: 'Query' } } } });
    expect(await (await fetch(`${url}/graphql`, { headers: { accept: 'text/html' } })).text()).not.toContain(
      'Apollo Sandbox',
    );
  });
});

describe('Apollo GraphOS', () => {
  it('gets no usage or schema reports, also when APOLLO_KEY and APOLLO_GRAPH_REF are set', async () => {
    const said: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void said.push(args.join(' ')));
    }
    const sent: string[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      sent.push(String(input instanceof Request ? input.url : input));
      return realFetch(input, init);
    });
    process.env.APOLLO_KEY = 'service:graph:not-a-real-key';
    process.env.APOLLO_GRAPH_REF = 'graph@current';
    try {
      const { url } = await startServer();
      expect(await graphql(url, LIMITS)).toEqual({ data: { limits: { seconds: 600 } } });
      await closeServers();
    } finally {
      delete process.env.APOLLO_KEY;
      delete process.env.APOLLO_GRAPH_REF;
      vi.restoreAllMocks();
    }

    expect(said.filter((line) => /usage reporting|schema reporting/i.test(line))).toEqual([]);
    expect(sent.filter((address) => !address.startsWith('http://127.0.0.1'))).toEqual([]);
  });
});

describe('the sandbox', () => {
  const html = { accept: 'text/html' };

  it('is the landing page of GET /graphql when it is on', async () => {
    const { url } = await startServer({ sandbox: true });

    const response = await fetch(`${url}/graphql`, { headers: html });

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Apollo Sandbox');
  });

  it('is off in production', async () => {
    const { url } = await startServer({ sandbox: false });

    const response = await fetch(`${url}/graphql`, { headers: html });

    expect(await response.text()).not.toContain('Apollo Sandbox');
  });
});

describe('errors', () => {
  const broken = '{ job(id: "x") { nothing } }';

  it('carry a stack trace when the sandbox is on, which makes the next test mean something', async () => {
    const { url } = await startServer({ sandbox: true });

    const result = await graphql(url, 'mutation { cancelJob(id: "x") { id } }');

    expect(result.errors?.[0].extensions?.stacktrace).toBeDefined();
  });

  it('carry no stack trace in production', async () => {
    const { url } = await startServer({ sandbox: false });

    const wrong = await graphql(url, 'mutation { cancelJob(id: "x") { id } }');
    const invalid = await graphql(url, broken);

    expect(JSON.stringify(wrong)).not.toMatch(/stacktrace|node_modules|\.ts:\d+/);
    expect(JSON.stringify(invalid)).not.toMatch(/stacktrace|node_modules|\.ts:\d+/);
  });

  it('of the server end a request with 500 and a short response, and have one line in the log with the cause', async () => {
    const lines = captureLog();
    const { url, dataDir } = await startServer({ sandbox: false });
    const files = join(dataDir, 'files');
    // The folder of uploads can't be written, as with a volume mounted with the wrong owner.
    await chmod(files, 0o500);
    try {
      const response = await upload(url, 'secret-name.mp3', 'sound');

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'Something went wrong.' });
      const logged = lines.filter((line) => line.includes('500'));
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain('POST /files');
      expect(logged[0]).toContain('EACCES');
      expect(logged[0]).not.toContain(dataDir);
      expect(lines.join('\n')).not.toContain('secret-name');
    } finally {
      await chmod(files, 0o700);
    }
  });

  it('of the server in a resolver end with INTERNAL_SERVER_ERROR and have one line in the log, without the query', async () => {
    const lines = captureLog();
    // A value that the schema can't give as an Int: an error without a code, as from a resolver that throws.
    const { url } = await startServer({ sandbox: false, maxQueue: 1.5 });

    const result = await graphql(url, 'query SECRET_NAME { SECRET_ALIAS: limits { queue } }');

    expect(result.errors?.[0].extensions?.code).toBe('INTERNAL_SERVER_ERROR');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('A GraphQL query ended with INTERNAL_SERVER_ERROR in the field limits: GraphQLError');
    expect(lines[0]).not.toContain('SECRET');
  });

  it('of the server in a resolver over the socket have one line in the log, without the query', async () => {
    const lines = captureLog();
    const { url } = await startServer({ sandbox: false, maxQueue: 1.5 });
    const client = createClient({
      url: `${url.replace('http', 'ws')}/graphql`,
      webSocketImpl: WebSocket,
      retryAttempts: 0,
    });

    const result = await new Promise<unknown>((resolve, reject) => {
      client.subscribe(
        {
          query: 'query SECRET_NAME { SECRET_ALIAS: limits { queue } }',
          // A variable that the query does not declare is ignored, and is not logged either.
          variables: { SECRET: 'SECRET' },
          operationName: 'SECRET_NAME',
        },
        { next: resolve, error: reject, complete: () => {} },
      );
    }).finally(() => client.dispose());

    expect(JSON.stringify(result)).toContain('errors');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      'A GraphQL query over the socket ended with INTERNAL_SERVER_ERROR in the field limits: GraphQLError',
    );
    expect(lines[0]).not.toContain('SECRET');
  });

  it('give a body that cannot be read as JSON a short response without a stack', async () => {
    const { url } = await startServer({ sandbox: false });

    const response = await fetch(`${url}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{ not json',
    });

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(await response.text()).not.toMatch(/node_modules|\.ts:\d+/);
  });
});

/** Runs one operation over the socket and returns every message the client got, the error of the operation last. */
async function overSocket(
  url: string,
  payload: { query: string; variables?: Record<string, unknown>; operationName?: string },
) {
  const client = createClient({
    url: `${url.replace('http', 'ws')}/graphql`,
    webSocketImpl: WebSocket,
    retryAttempts: 0,
  });
  const got: unknown[] = [];
  await new Promise<void>((resolve) => {
    client.subscribe(payload, {
      next: (value) => got.push(value),
      error: (error) => {
        got.push(error);
        resolve();
      },
      complete: resolve,
    });
  }).finally(() => client.dispose());
  return got;
}

describe('the log, for a request that a client got wrong', () => {
  const aliases = Array.from({ length: MOST_ALIASES + 1 }, (_, i) => `a${i}: limits { seconds }`).join(' ');
  const cases: [string, { query: string; variables?: Record<string, unknown>; operationName?: string }][] = [
    ['a missing variable', { query: 'query($i: ID!) { job(id: $i) { id } }', variables: {} }],
    ['a variable of the wrong type', { query: 'query($i: ID!) { job(id: $i) { id } }', variables: { i: { a: 1 } } }],
    [
      'a wrong enum value',
      {
        query: 'query($l: Level) { job(id: "nothing") { result { ... on RecordingScore { musicXml(level: $l) } } } }',
        variables: { l: 'SECRET' },
      },
    ],
    ['an argument of the wrong type in the document', { query: '{ job(id: { a: 1 }) { id } }' }],
    ['an unknown field', { query: '{ SECRET }' }],
    ['a document that does not parse', { query: '{ job(' }],
    ['no operation of the given name', { query: 'query A { limits { seconds } }', operationName: 'SECRET' }],
    ['a request over the alias limit', { query: `{ ${aliases} }` }],
    ['an unknown job ID', { query: 'mutation { cancelJob(id: "SECRET") { id } }' }],
    ['an unknown file ID', { query: 'mutation { transcribeRecording(file: "SECRET") { id } }' }],
  ];

  it.each(cases)('has no line for %s, over HTTP and over the socket', async (_name, payload) => {
    const lines = captureLog();
    const { url } = await startServer({ sandbox: false });

    const http = await graphql(url, payload.query, payload.variables, {}, payload.operationName);
    const socket = await overSocket(url, payload);

    expect(http.errors?.length).toBeGreaterThan(0);
    // An error of the operation, or for a document that does not parse, the close of the socket.
    expect(socket.length).toBeGreaterThan(0);
    expect(lines).toEqual([]);
  });

  it('has no line for a subscription to an unknown job', async () => {
    const lines = captureLog();
    const { url } = await startServer({ sandbox: false });

    await overSocket(url, { query: 'subscription { jobUpdated(id: "SECRET") { id } }' });

    expect(lines).toEqual([]);
  });

  it('has no line for a message over the socket that is not a message of the protocol', async () => {
    const lines = captureLog();
    const { url } = await startServer({ sandbox: false });
    const socket = new WebSocket(`${url.replace('http', 'ws')}/graphql`, 'graphql-transport-ws');
    await new Promise((resolve) => socket.once('open', resolve));
    socket.send(JSON.stringify({ type: 'connection_init' }));
    await new Promise((resolve) => socket.once('message', resolve));

    socket.send('SECRET, not JSON');
    const [code] = (await once(socket, 'close')) as [number];

    expect(code).toBe(4400);
    expect(lines).toEqual([]);
  });

  it('gives a wrong variable the code BAD_USER_INPUT over the socket, as over HTTP', async () => {
    const { url } = await startServer({ sandbox: false });
    const payload = { query: 'query($i: ID!) { job(id: $i) { id } }', variables: {} };

    const http = await graphql(url, payload.query, payload.variables);
    const socket = await overSocket(url, payload);

    expect(http.errors?.[0].extensions?.code).toBe('BAD_USER_INPUT');
    expect(socket).toEqual([{ errors: [expect.objectContaining({ extensions: { code: 'BAD_USER_INPUT' } })] }]);
  });
});
