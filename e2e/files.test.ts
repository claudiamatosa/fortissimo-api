import { readdir } from 'node:fs/promises';
import { request } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { closeServers, graphql, startServer, transcribe, upload, uploaded, waitForState } from './server.ts';

const CANCEL = 'mutation($id: ID!) { cancelJob(id: $id) { id state } }';

afterEach(closeServers);

/** A GET with the path exactly as given, which `fetch` would tidy up (`..` is removed from a URL). */
function rawGet(url: string, path: string): Promise<{ status: number; body: string }> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    request({ hostname, port, path, method: 'GET' }, (response) => {
      let body = '';
      response.on('data', (chunk) => {
        body += chunk;
      });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
    })
      .on('error', reject)
      .end();
  });
}

const filesOnDisk = (dataDir: string) => readdir(join(dataDir, 'files'));

describe('POST /files', () => {
  it('stores an upload and answers 201 with the ID, the name and the size', async () => {
    const { url, dataDir } = await startServer();

    const response = await upload(url, 'song.mp3', 'twelve bytes');

    expect(response.status).toBe(201);
    const body = (await response.json()) as { id: string; name: string; bytes: number };
    expect(body).toEqual({ id: expect.any(String), name: 'song.mp3', bytes: 12 });
    expect(await filesOnDisk(dataDir)).toEqual([body.id]);
  });

  it('keeps a name with a path only as text, and stores the file under the ID', async () => {
    const { url, dataDir } = await startServer();

    const response = await upload(url, '../../evil.mp3');

    const body = (await response.json()) as { id: string; name: string };
    expect(response.status).toBe(201);
    expect(await filesOnDisk(dataDir)).toEqual([body.id]);
    expect(body.name).not.toContain('/');
  });

  it('answers 400 without a file', async () => {
    const { url } = await startServer();
    const form = new FormData();
    form.set('note', 'no file here');

    const response = await fetch(`${url}/files`, { method: 'POST', body: form });

    expect(response.status).toBe(400);
  });

  it('answers 400 when the file is in a field with another name', async () => {
    const { url, dataDir } = await startServer();
    const form = new FormData();
    form.set('upload', new Blob(['sound']), 'song.mp3');

    const response = await fetch(`${url}/files`, { method: 'POST', body: form });

    expect(response.status).toBe(400);
    expect(await filesOnDisk(dataDir)).toEqual([]);
  });

  it('answers 400 for a content type that is not multipart/form-data', async () => {
    const { url } = await startServer();

    const response = await fetch(`${url}/files`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });

    expect(response.status).toBe(400);
  });

  it('responds with 413 over the limit and leaves no file behind', async () => {
    const { url, dataDir } = await startServer({}, { fileBytes: 10 });

    const response = await upload(url, 'song.mp3', 'x'.repeat(11));

    expect(response.status).toBe(413);
    expect(await filesOnDisk(dataDir)).toEqual([]);
  });

  it('accepts a file of exactly the limit', async () => {
    const { url } = await startServer({}, { fileBytes: 10 });

    const response = await upload(url, 'song.mp3', 'x'.repeat(10));

    expect(response.status).toBe(201);
  });

  it('takes the first file only', async () => {
    const { url, dataDir } = await startServer();
    const form = new FormData();
    form.append('file', new Blob(['first']), 'one.mp3');
    form.append('file', new Blob(['second, longer']), 'two.mp3');

    const response = await fetch(`${url}/files`, { method: 'POST', body: form });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ name: 'one.mp3', bytes: 5 });
    expect(await filesOnDisk(dataDir)).toHaveLength(1);
  });

  it('leaves no file behind when the request is cut off', async () => {
    const { url, dataDir } = await startServer();
    const { hostname, port } = new URL(url);
    const boundary = 'cut';
    const head =
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="song.mp3"\r\n` +
      'Content-Type: audio/mpeg\r\n\r\nthe first part of the sound';
    const socket = connect(Number(port), hostname);
    socket.write(
      `POST /files HTTP/1.1\r\nHost: ${hostname}\r\nContent-Type: multipart/form-data; boundary=${boundary}\r\n` +
        `Content-Length: 100000\r\n\r\n${head}`,
    );

    // Wait until the server has begun to store the file, then drop the connection.
    for (let tries = 0; (await filesOnDisk(dataDir)).length === 0; tries++) {
      if (tries > 100) throw new Error('The upload never started.');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    socket.destroy();

    for (let tries = 0; (await filesOnDisk(dataDir)).length > 0; tries++) {
      if (tries > 100) throw new Error('The file was left on disk.');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(await filesOnDisk(dataDir)).toEqual([]);
  });
});

/** Sends a raw upload: the head of a form with one file part, then `rest`. Content-Length is the real length. */
function rawUpload(url: string, rest: string, { end }: { end: boolean }) {
  const { hostname, port } = new URL(url);
  const head =
    '--cut\r\nContent-Disposition: form-data; name="file"; filename="song.mp3"\r\nContent-Type: audio/mpeg\r\n\r\nsound';
  const body = head + rest;
  const socket = connect(Number(port), hostname);
  let answer = '';
  socket.on('data', (chunk) => {
    answer += chunk;
  });
  socket.on('error', () => {});
  socket.write(
    `POST /files HTTP/1.1\r\nHost: ${hostname}\r\nContent-Type: multipart/form-data; boundary=cut\r\n` +
      `Content-Length: ${end ? Buffer.byteLength(body) : 100000}\r\nConnection: close\r\n\r\n${body}`,
  );
  return { socket, answer: () => answer };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until the folder is empty, for at most `timeoutMs`: the time of a slow runner is not a count of tries. */
async function untilEmpty(dataDir: string, timeoutMs = 10_000) {
  const until = Date.now() + timeoutMs;
  while ((await filesOnDisk(dataDir)).length > 0) {
    if (Date.now() > until) throw new Error('A file was left on disk.');
    await pause(20);
  }
}

describe('a request that does not end well after the file part', () => {
  it('leaves no file and keeps no place when the request is cut off after the boundary', async () => {
    const { url, dataDir } = await startServer({}, { waitingFiles: 1 });
    const { socket } = rawUpload(url, '\r\n--cut\r\n', { end: false });

    await pause(300);
    socket.destroy();

    await untilEmpty(dataDir);
    expect((await upload(url, 'song.mp3')).status).toBe(201);
  });

  it('responds with 400, leaves no file and keeps no place when a part after the file is malformed', async () => {
    const { url, dataDir } = await startServer({}, { waitingFiles: 1 });
    const { socket, answer } = rawUpload(url, '\r\n--cut\r\nthis is not a header\r\n\r\nx\r\n--cut--\r\n', {
      end: true,
    });

    for (let tries = 0; !answer().includes('\r\n\r\n'); tries++) {
      if (tries > 100) throw new Error('No answer came.');
      await pause(20);
    }
    socket.destroy();

    expect(answer()).toMatch(/^HTTP\/1\.1 400/);
    await untilEmpty(dataDir);
    expect((await upload(url, 'song.mp3')).status).toBe(201);
  });
});

describe('uploads that wait for a job', () => {
  it('responds with 429 with a JSON body when as many wait as the server allows, until a job takes one', async () => {
    const { url, dataDir } = await startServer({}, { waitingFiles: 2 });
    const first = await uploaded(url, 'one.mp3');
    await uploaded(url, 'two.mp3');

    const refused = await upload(url, 'three.mp3');

    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: expect.any(String) });
    expect(await filesOnDisk(dataDir)).toHaveLength(2);

    const started = await graphql(url, 'mutation($file: ID!) { transcribeRecording(file: $file) { id } }', {
      file: first,
    });
    await waitForState(url, started.data.transcribeRecording.id, ['DONE']);
    expect((await upload(url, 'three.mp3')).status).toBe(201);
  });

  it('counts an upload again as waiting only until a job takes it', async () => {
    const { url } = await startServer({}, { waitingFiles: 1 });
    const file = await uploaded(url, 'one.mp3');
    const started = await graphql(url, 'mutation($file: ID!) { transcribeRecording(file: $file) { id } }', { file });

    // The job holds the file, so the place is free at once, even while the job runs.
    expect((await upload(url, 'two.mp3')).status).toBe(201);
    await waitForState(url, started.data.transcribeRecording.id, ['DONE']);
  });
});

describe('the bytes of the uploads that wait for a job', () => {
  // The least that readConfig accepts is one file of 200 MB. A test sets the limit through the Config it passes to
  // createServer, which does not go through readConfig, so that a small limit can be used.
  const small = { maxWaitingBytes: 20 };

  it('responds with 201 up to the limit, then 507 with a JSON body and nothing left on disk', async () => {
    const { url, dataDir } = await startServer(small);
    expect((await upload(url, 'one.mp3', 'x'.repeat(10))).status).toBe(201);
    expect((await upload(url, 'two.mp3', 'x'.repeat(10))).status).toBe(201);

    const refused = await upload(url, 'three.mp3', 'x');

    expect(refused.status).toBe(507);
    expect(await refused.json()).toEqual({ error: expect.any(String) });
    expect(await filesOnDisk(dataDir)).toHaveLength(2);
  });

  it('stops an upload that passes the limit while it arrives, and removes the part that was written', async () => {
    const { url, dataDir } = await startServer(small);
    await uploaded(url, 'one.mp3');

    const refused = await upload(url, 'big.mp3', 'x'.repeat(30));

    expect(refused.status).toBe(507);
    expect(await filesOnDisk(dataDir)).toHaveLength(1);
    expect((await upload(url, 'ok.mp3', 'x'.repeat(15))).status).toBe(201);
  });

  it('responds with 429 before 507 when both limits are reached', async () => {
    const { url } = await startServer(small, { waitingFiles: 1 });
    await upload(url, 'one.mp3', 'x'.repeat(20));

    expect((await upload(url, 'two.mp3')).status).toBe(429);
  });

  it('responds with 413 for a file that is larger than the file limit, also when the bytes would fit', async () => {
    const { url } = await startServer({ maxWaitingBytes: 1000 }, { fileBytes: 10 });

    expect((await upload(url, 'big.mp3', 'x'.repeat(11))).status).toBe(413);
  });

  it('accepts an upload again once the job that took a file has ended', async () => {
    const { url } = await startServer(small);
    const first = await uploaded(url, 'one.mp3');
    expect((await upload(url, 'two.mp3', 'x'.repeat(16))).status).toBe(507);

    const started = await graphql(url, 'mutation($file: ID!) { transcribeRecording(file: $file) { id } }', {
      file: first,
    });
    await waitForState(url, started.data.transcribeRecording.id, ['DONE']);

    expect((await upload(url, 'three.mp3', 'x'.repeat(16))).status).toBe(201);
  });

  // Each way a job can end gives the bytes of the upload back; until then they count, while the job waits or runs.
  it.each([
    ['DONE', 'song.mp3', undefined],
    ['FAILED', 'fail-no-melody.mp3', undefined],
    ['CANCELLED while it runs', 'slow.mp3', 'RUNNING'],
    ['CANCELLED while it waits', 'song.mp3', 'QUEUED'],
  ])('counts the bytes of an upload until the job that took it ends as %s', async (_name, name, cancelWhen) => {
    const { url } = await startServer(small);
    // A job that runs first, so that the job of the test can wait.
    const first = cancelWhen === 'QUEUED' ? await transcribe(url, 'slow.mp3') : undefined;
    if (first) await waitForState(url, first, ['RUNNING']);
    const upload15 = await upload(url, name, 'x'.repeat(15));
    const { id: file } = (await upload15.json()) as { id: string };
    const started = await graphql(url, 'mutation($file: ID!) { transcribeRecording(file: $file) { id } }', { file });
    const job = started.data.transcribeRecording.id;
    if (cancelWhen) await waitForState(url, job, [cancelWhen]);

    // 15 of the 20 bytes are held while the job has not ended.
    if (cancelWhen) expect((await upload(url, 'two.mp3', 'x'.repeat(10))).status).toBe(507);
    if (cancelWhen) await graphql(url, CANCEL, { id: job });
    await waitForState(url, job, ['DONE', 'FAILED', 'CANCELLED']);

    // 15 + 14 would pass the limit, so this fits only once the 15 bytes are given back. The slow job holds 5.
    expect((await upload(url, 'three.mp3', 'x'.repeat(14))).status).toBe(201);
    if (first) await graphql(url, CANCEL, { id: first });
  });

  it('accepts an upload again after the keep time has passed', async () => {
    // Overrides do not go through readConfig, so a test can use a keep time of 0.6 seconds.
    const { url, dataDir } = await startServer({ ...small, keepMinutes: 0.01 });
    await uploaded(url, 'one.mp3');

    // The keep time is 0.6 seconds, and the wait has 10 seconds more, whatever the speed of the runner.
    await untilEmpty(dataDir);

    expect((await upload(url, 'two.mp3', 'x'.repeat(16))).status).toBe(201);
  });

  it('refuses a large upload against a full store at once, leaves nothing and keeps serving', async () => {
    const { url, dataDir } = await startServer(small);
    await upload(url, 'one.mp3', 'x'.repeat(20));
    const { hostname, port } = new URL(url);
    const size = 5 * 1024 ** 2;
    const head =
      '--cut\r\nContent-Disposition: form-data; name="file"; filename="big.mp3"\r\nContent-Type: audio/mpeg\r\n\r\n';
    const tail = '\r\n--cut--\r\n';
    const socket = connect(Number(port), hostname);
    let answer = '';
    socket.on('data', (chunk) => {
      answer += chunk;
    });
    socket.on('error', () => {});
    const closed = new Promise((resolve) => socket.on('close', resolve));
    socket.write(
      `POST /files HTTP/1.1\r\nHost: ${hostname}\r\nContent-Type: multipart/form-data; boundary=cut\r\n` +
        `Content-Length: ${head.length + size + tail.length}\r\nConnection: close\r\n\r\n${head}`,
    );
    // Keep writing until the server closes the connection, or all of the body is sent.
    const chunk = Buffer.alloc(64 * 1024, 'x');
    for (let sent = 0; sent < size && !socket.destroyed; sent += chunk.length) {
      if (!socket.write(chunk)) await Promise.race([new Promise((r) => socket.once('drain', r)), closed]);
    }
    if (!socket.destroyed) socket.write(tail);
    await Promise.race([closed, pause(5000)]);
    socket.destroy();

    expect(answer).not.toMatch(/^HTTP\/1\.1 201/);
    if (answer !== '') expect(answer).toMatch(/^HTTP\/1\.1 507/);
    expect(await filesOnDisk(dataDir)).toHaveLength(1);
    // The count is as it was: the store is still full, and the server still responds.
    expect((await upload(url, 'two.mp3', 'x')).status).toBe(507);
    expect((await fetch(`${url}/files/3f1c0f0e-0000-4000-8000-000000000000`)).status).toBe(404);
  });
});

describe('GET /files/:id', () => {
  it.each([
    ['an unknown ID', '/files/3f1c0f0e-0000-4000-8000-000000000000'],
    ['a path', '/files/../../etc/passwd'],
    ['an absolute path', '/files//etc/passwd'],
    ['an ID with a slash', '/files/abc/def'],
    ['an encoded path', '/files/..%2F..%2Fetc%2Fpasswd'],
    ['an encoded absolute path', '/files/%2Fetc%2Fpasswd'],
    ['an encoded dot path', '/files/%2e%2e%2f%2e%2e%2fetc%2fpasswd'],
    ['a double encoded path', '/files/..%252F..%252Fetc%252Fpasswd'],
  ])('answers 404 for %s', async (_name, path) => {
    const { url } = await startServer();

    const { status, body } = await rawGet(url, path);

    expect(status).toBe(404);
    expect(body).not.toContain('root:');
  });

  it('answers 404 for an upload, which is not a result', async () => {
    const { url } = await startServer();
    const { id } = (await (await upload(url, 'song.mp3', 'secret sound')).json()) as { id: string };

    const response = await fetch(`${url}/files/${id}`);

    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('secret sound');
  });
});

describe('the time that a request may take to arrive', () => {
  /** Waits until the server has sent a status line or closed the connection, and returns what it sent. */
  async function ending(socket: ReturnType<typeof connect>, answer: () => string, timeoutMs = 10_000) {
    const until = Date.now() + timeoutMs;
    while (!answer().includes('\r\n') && !socket.destroyed && !socket.readableEnded) {
      if (Date.now() > until) throw new Error('The server neither responded nor closed the connection.');
      await pause(20);
    }
    return answer();
  }

  it('ends an upload that takes longer than the limit with 408, and leaves no file and no place', async () => {
    const { url, dataDir } = await startServer({}, { uploadMs: 1000, waitingFiles: 1 });
    const { socket, answer } = rawUpload(url, ' and more, slowly', { end: false });
    socket.on('end', () => socket.destroy());

    expect(await ending(socket, answer)).toMatch(/^HTTP\/1\.1 408/);
    socket.destroy();

    await untilEmpty(dataDir);
    expect((await upload(url, 'song.mp3')).status).toBe(201);
  });

  it('ends a request to /graphql that takes longer than the limit of the other routes with 408', async () => {
    const { url } = await startServer({}, { requestMs: 500 });
    const { hostname, port } = new URL(url);
    const socket = connect(Number(port), hostname);
    let answer = '';
    socket.on('data', (chunk) => {
      answer += chunk;
    });
    socket.on('error', () => {});
    socket.write(
      `POST /graphql HTTP/1.1\r\nHost: ${hostname}\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{"query":`,
    );

    expect(await ending(socket, () => answer)).toMatch(/^HTTP\/1\.1 408/);
    socket.destroy();
  });

  /** Sends the head of a request with a body that never ends, and returns the socket and what came back. */
  function slowRequest(url: string, head: string, body = 'the start of a body') {
    const { hostname, port } = new URL(url);
    const socket = connect(Number(port), hostname);
    let answer = '';
    socket.on('data', (chunk) => {
      answer += chunk;
    });
    socket.on('error', () => {});
    const closed = new Promise<number>((resolve) => socket.on('close', () => resolve(Date.now())));
    socket.write(`${head.replaceAll('HOST', hostname)}\r\nContent-Length: 100000\r\n\r\n${body}`);
    return { socket, answer: () => answer, closed };
  }
  const multipart = 'Content-Type: multipart/form-data; boundary=cut';

  it('responds with 401 to a slow upload without the key, and closes the connection, not holding it for the upload time', async () => {
    const { url } = await startServer({ apiKey: 'a-long-secret-key' }, { uploadMs: 60_000, requestMs: 60_000 });
    const started = Date.now();
    const { socket, answer, closed } = slowRequest(url, `POST /files HTTP/1.1\r\nHost: HOST\r\n${multipart}`);

    const at = await Promise.race([closed, pause(5000).then(() => 0)]);
    socket.destroy();

    expect(answer()).toMatch(/^HTTP\/1\.1 401/);
    expect(answer()).toMatch(/connection: close/i);
    expect(at).toBeGreaterThan(0);
    expect(at - started).toBeLessThan(5000);
  });

  it('gives a slow upload with the key the upload time, then ends it with 408, with nothing on disk and the bytes given back', async () => {
    const key = 'a-long-secret-key';
    const { url, dataDir } = await startServer(
      { apiKey: key, maxWaitingBytes: 20 },
      { uploadMs: 2000, requestMs: 500 },
    );
    const { socket, answer, closed } = slowRequest(
      url,
      `POST /files HTTP/1.1\r\nHost: HOST\r\nAuthorization: Bearer ${key}\r\n${multipart}`,
      '--cut\r\nContent-Disposition: form-data; name="file"; filename="a.mp3"\r\n\r\nsound',
    );

    await pause(1200);
    expect(answer()).toBe('');
    await Promise.race([closed, pause(5000)]);
    socket.destroy();

    expect(answer()).toMatch(/^HTTP\/1\.1 408/);
    await untilEmpty(dataDir);
    expect((await upload(url, 'full.mp3', 'x'.repeat(20), { authorization: `Bearer ${key}` })).status).toBe(201);
  });

  it('closes a request to a route that does not exist with a body that never ends', async () => {
    const { url } = await startServer({}, { requestMs: 500 });
    const { socket, answer, closed } = slowRequest(url, 'POST /nothing HTTP/1.1\r\nHost: HOST');

    const at = await Promise.race([closed, pause(5000).then(() => 0)]);
    socket.destroy();

    // Express waits for the body before it sends 404, so the time limit ends the request first.
    expect(answer()).toMatch(/^HTTP\/1\.1 (404|408)/);
    expect(at).toBeGreaterThan(0);
  });

  it('gives an upload more time than the other routes', async () => {
    const { url } = await startServer({}, { uploadMs: 3000, requestMs: 500 });
    const { socket, answer } = rawUpload(url, '', { end: false });

    await pause(1500);
    expect(answer()).toBe('');
    socket.destroy();
  });
});
