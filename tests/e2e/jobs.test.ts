import { createClient } from 'graphql-ws';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { MOST_ALIASES } from '../../src/graph/aliasLimit.ts';
import { SERVER_REASONS, toEnumName } from '../../src/graph/schema.ts';
import { captureLog } from '../../src/test/log.ts';
import { closeServers, graphql, startServer, transcribe, uploaded, waitForState } from './server.ts';

afterEach(closeServers);

const TRANSCRIBE = 'mutation($file: ID!) { transcribeRecording(file: $file) { id state position } }';
const READ_SHEET = 'mutation($files: [ID!]!) { readSheetMusic(files: $files) { id state } }';
const CANCEL = 'mutation($id: ID!) { cancelJob(id: $id) { id state } }';

const RECORDING_RESULT = `result { __typename ... on RecordingScore {
  notes { start end midi } beats { beats beatsPerBar bpm } backingUrl
  beginner: musicXml expert: musicXml(level: EXPERT)
} }`;

const ROOT = /^<\?xml[^>]*\?>\s*(<!DOCTYPE[^>]*>\s*)?<score-partwise/;

describe('transcribeRecording', () => {
  it('ends in DONE with the notes, the beats, the score of every level and a backing that downloads as WAV', async () => {
    const { url } = await startServer();
    const id = await transcribe(url, 'song.mp3');

    const job = await waitForState(url, id, ['DONE'], RECORDING_RESULT);

    expect(job).toMatchObject({ step: null, fraction: null, position: null, failure: null });
    expect(job.result.__typename).toBe('RecordingScore');
    expect(job.result.notes).toHaveLength(16);
    expect(job.result.beats.bpm).toBe(120);
    expect(job.result.beginner.startsWith('<?xml')).toBe(true);
    expect(job.result.beginner).toMatch(ROOT);
    expect(job.result.expert).toMatch(ROOT);
    expect(job.result.beginner).toContain('song');
    expect(job.result.beginner).not.toContain('song.mp3');
    expect(job.result.backingUrl).toMatch(/^\/files\/[^/]+$/);

    const backing = await fetch(`${url}${job.result.backingUrl}`);
    expect(backing.status).toBe(200);
    expect(backing.headers.get('content-type')).toBe('audio/wav');
    const bytes = Buffer.from(await backing.arrayBuffer());
    expect(bytes.subarray(0, 4).toString()).toBe('RIFF');
    expect(bytes.subarray(8, 12).toString()).toBe('WAVE');
  });

  it('shows the place in line of a job that waits', async () => {
    const { url } = await startServer();
    const slow = await transcribe(url, 'slow.mp3');
    await waitForState(url, slow, ['RUNNING']);

    const waiting = await transcribe(url, 'song.mp3');
    const job = await waitForState(url, waiting, ['QUEUED']);

    expect(job.position).toBe(1);
    await graphql(url, CANCEL, { id: slow });
    await waitForState(url, waiting, ['DONE']);
  });
});

describe('readSheetMusic', () => {
  it('ends in DONE with the title, the composer and the movements', async () => {
    const { url } = await startServer();
    const file = await uploaded(url, 'piece.pdf');
    const started = await graphql(url, READ_SHEET, { files: [file] });

    const job = await waitForState(
      url,
      started.data.readSheetMusic.id,
      ['DONE'],
      `result { __typename ... on SheetScore { title composer musicXml hardToRead movements { measure title key { tonic minor } } } }`,
    );

    expect(job.result.__typename).toBe('SheetScore');
    expect(job.result).toMatchObject({ title: 'Stand-in piece', composer: 'Nobody', hardToRead: false });
    expect(job.result.musicXml).toMatch(ROOT);
    expect(job.result.movements).toEqual([
      { measure: 0, title: null, key: null },
      { measure: 8, title: 'II', key: null },
    ]);
  });
});

describe('jobUpdated', () => {
  it('sends RUNNING with a step, then DONE, and then completes', async () => {
    const { url } = await startServer();
    const slow = await transcribe(url, 'slow.mp3');
    await waitForState(url, slow, ['RUNNING']);
    const id = await transcribe(url, 'song.mp3');
    const client = createClient({
      url: `${url.replace('http', 'ws')}/graphql`,
      webSocketImpl: WebSocket,
      retryAttempts: 0,
    });

    const states: { state: string; step: string | null; position: number | null }[] = [];
    const done = new Promise<void>((resolve, reject) => {
      client.subscribe(
        { query: 'subscription($id: ID!) { jobUpdated(id: $id) { state step position } }', variables: { id } },
        {
          next: ({ data }) => {
            states.push(data?.jobUpdated as (typeof states)[number]);
            // Let the first job go once the first message has arrived.
            if (states.length === 1) void graphql(url, CANCEL, { id: slow });
          },
          error: reject,
          complete: resolve,
        },
      );
    });
    await done;
    await client.dispose();

    expect(states[0]).toMatchObject({ state: 'QUEUED', position: 1 });
    expect(states.some((s) => s.state === 'RUNNING' && s.step !== null)).toBe(true);
    expect(states.at(-1)).toMatchObject({ state: 'DONE', step: null });
    expect(states.filter((s) => s.state === 'DONE')).toHaveLength(1);
  });
});

describe('the place in line', () => {
  const follow = (url: string, id: string) => {
    const client = createClient({
      url: `${url.replace('http', 'ws')}/graphql`,
      webSocketImpl: WebSocket,
      retryAttempts: 0,
    });
    const seen: { state: string; position: number | null }[] = [];
    const done = new Promise<void>((resolve, reject) => {
      client.subscribe(
        { query: 'subscription($id: ID!) { jobUpdated(id: $id) { state position } }', variables: { id } },
        {
          next: ({ data }) => void seen.push(data?.jobUpdated as (typeof seen)[number]),
          error: reject,
          complete: resolve,
        },
      );
    });
    return { seen, done, stop: () => client.dispose() };
  };
  const until = async (done: () => boolean) => {
    for (let tries = 0; !done(); tries++) {
      if (tries > 400) throw new Error('The update never came.');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };

  it('is sent when the job before starts', async () => {
    const { url } = await startServer();
    const slow = await transcribe(url, 'slow.mp3');
    await waitForState(url, slow, ['RUNNING']);
    const second = await transcribe(url, 'slow.mp3');
    const third = await transcribe(url, 'song.mp3');
    const { seen, stop } = follow(url, third);
    await until(() => seen.length === 1);

    await graphql(url, CANCEL, { id: slow });
    await until(() => seen.some((job) => job.position === 1));

    expect(seen[0]).toEqual({ state: 'QUEUED', position: 2 });
    expect(seen[1]).toEqual({ state: 'QUEUED', position: 1 });
    await graphql(url, CANCEL, { id: second });
    await stop();
  });

  it('is sent when the job before is cancelled', async () => {
    const { url } = await startServer();
    const slow = await transcribe(url, 'slow.mp3');
    await waitForState(url, slow, ['RUNNING']);
    const second = await transcribe(url, 'song.mp3');
    const third = await transcribe(url, 'song.mp3');
    const { seen, stop } = follow(url, third);
    await until(() => seen.length === 1);

    await graphql(url, CANCEL, { id: second });
    await until(() => seen.some((job) => job.position === 1));

    expect(seen.map((job) => job.position)).toEqual([2, 1]);
    await graphql(url, CANCEL, { id: slow });
    await stop();
  });
});

describe('musicXml', () => {
  const scoreWith = (count: number) =>
    `query($id: ID!) { job(id: $id) { result { ... on RecordingScore { ${Array.from(
      { length: count },
      (_, i) => `a${i}: musicXml(level: BEGINNER)`,
    ).join(' ')} } } } }`;

  it(`can be asked for ${MOST_ALIASES} times in one request, with aliases, and the levels still differ`, async () => {
    const { url } = await startServer();
    const id = await transcribe(url, 'song.mp3');
    await waitForState(url, id, ['DONE']);
    // The aliases a0 to a27, b and e: 30 in all.
    const aliases = Array.from({ length: MOST_ALIASES - 2 }, (_, i) => `a${i}: musicXml(level: BEGINNER)`).join(' ');

    const result = await graphql(
      url,
      `query($id: ID!) { job(id: $id) { result { ... on RecordingScore { ${aliases} b: musicXml(level: BEGINNER) e: musicXml(level: EXPERT) } } } }`,
      { id },
    );

    expect(result.errors).toBeUndefined();
    const score = result.data.job.result;
    expect(
      new Set(
        Object.entries(score)
          .filter(([key]) => key.startsWith('a'))
          .map(([, xml]) => xml),
      ).size,
    ).toBe(1);
    expect(score.a0).toBe(score.b);
    expect(score.e).toMatch(ROOT);
  });

  it('responds with a validation error to a request with more aliases than the limit, over HTTP', async () => {
    const { url } = await startServer();
    const response = await fetch(`${url}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: scoreWith(MOST_ALIASES + 1), variables: { id: 'x' } }),
    });

    expect(response.status).toBe(400);
    const body = (await response.json()) as { errors: { message: string; extensions: { code: string } }[] };
    expect(body.errors[0].extensions.code).toBe('GRAPHQL_VALIDATION_FAILED');
    expect(body.errors[0].message).toContain('aliases');
    expect((await graphql(url, scoreWith(MOST_ALIASES), { id: 'x' })).errors).toBeUndefined();
  });

  it('responds with a validation error to a request with more aliases than the limit, over the socket', async () => {
    const { url } = await startServer();
    const client = createClient({
      url: `${url.replace('http', 'ws')}/graphql`,
      webSocketImpl: WebSocket,
      retryAttempts: 0,
    });
    const run = (query: string) =>
      new Promise<unknown>((resolve) => {
        client.subscribe(
          { query, variables: { id: 'x' } },
          { next: resolve, error: resolve, complete: () => resolve('complete') },
        );
      });

    const over = await run(scoreWith(MOST_ALIASES + 1));
    const at = await run(scoreWith(MOST_ALIASES));
    await client.dispose();

    expect(JSON.stringify(over)).toContain('aliases');
    expect(at).toEqual({ data: { job: null } });
  });
});

describe('failures', () => {
  it.each(SERVER_REASONS)('a job that fails with %s is FAILED with that reason', async (reason) => {
    const { url } = await startServer();
    const id = await transcribe(url, `fail-${reason}.mp3`);

    const job = await waitForState(url, id, ['FAILED']);

    expect(job.failure).toBe(toEnumName(reason));
    expect(job.step).toBeNull();
  });

  it('a thread that ends without a result is FAILED with FAILED, and the next job runs', async () => {
    const { url } = await startServer();
    const crashed = await transcribe(url, 'crash.mp3');
    const next = await transcribe(url, 'song.mp3');

    const job = await waitForState(url, crashed, ['FAILED']);

    expect(job.failure).toBe('FAILED');
    expect((await waitForState(url, next, ['DONE'])).state).toBe('DONE');
  });
});

describe('the time limit of a job', () => {
  it('fails a job that runs longer than MAX_JOB_MINUTES as FAILED with FAILED, and the next job runs', async () => {
    // Overrides do not go through readConfig, so a test can use a limit of 1.2 seconds.
    const { url } = await startServer({ maxJobMinutes: 0.02 });
    const slow = await uploaded(url, 'slow.pdf');
    const started = await graphql(url, READ_SHEET, { files: [slow] });
    const next = await transcribe(url, 'song.mp3');

    const job = await waitForState(url, started.data.readSheetMusic.id, ['FAILED']);

    expect(job.failure).toBe('FAILED');
    expect((await waitForState(url, next, ['DONE'])).state).toBe('DONE');
  });
});

describe('the log', () => {
  it('has the name of an unexpected error in an engine, and nothing of the message, which can hold text of the upload', async () => {
    const lines = captureLog();
    const { url } = await startServer();
    const id = await transcribe(url, 'unexpected-SECRET-FROM-UPLOAD.mp3');

    const job = await waitForState(url, id, ['FAILED']);

    expect(job.failure).toBe('FAILED');
    const ended = lines.find((line) => line.includes(`Job ${id} ended`)) ?? '';
    expect(ended).toContain('SyntaxError');
    expect(lines.join('\n')).not.toContain('SECRET');
  });
});

describe('cancelJob', () => {
  it('stops a job that runs, and the next job runs', async () => {
    const { url } = await startServer();
    const slow = await transcribe(url, 'slow.mp3');
    await waitForState(url, slow, ['RUNNING']);
    const next = await transcribe(url, 'song.mp3');

    const cancelled = await graphql(url, CANCEL, { id: slow });

    expect(cancelled.data.cancelJob).toEqual({ id: slow, state: 'CANCELLED' });
    expect((await waitForState(url, next, ['DONE'])).state).toBe('DONE');
    expect((await waitForState(url, slow, ['CANCELLED'])).state).toBe('CANCELLED');
  });

  it('returns a job that has ended as it is', async () => {
    const { url } = await startServer();
    const id = await transcribe(url, 'song.mp3');
    await waitForState(url, id, ['DONE']);

    const result = await graphql(url, CANCEL, { id });

    expect(result.data.cancelJob).toEqual({ id, state: 'DONE' });
  });

  it('responds with JOB_NOT_FOUND for an ID that no job has', async () => {
    const { url } = await startServer();

    const result = await graphql(url, CANCEL, { id: 'nothing' });

    expect(result.errors?.[0].extensions?.code).toBe('JOB_NOT_FOUND');
  });
});

describe('job', () => {
  it('is null for an ID that no job has', async () => {
    const { url } = await startServer();

    const result = await graphql(url, '{ job(id: "nothing") { id } }');

    expect(result).toEqual({ data: { job: null } });
  });
});

describe('the line', () => {
  it('responds with QUEUE_FULL to a job that does not fit, and keeps the upload for later', async () => {
    const { url } = await startServer({ maxQueue: 1 });
    const slow = await transcribe(url, 'slow.mp3');
    await waitForState(url, slow, ['RUNNING']);
    const second = await transcribe(url, 'song.mp3');
    const third = await uploaded(url, 'again.mp3');

    const refused = await graphql(url, TRANSCRIBE, { file: third });

    expect(refused.errors?.[0].extensions?.code).toBe('QUEUE_FULL');
    await graphql(url, CANCEL, { id: slow });
    await waitForState(url, second, ['DONE']);
    const retried = await graphql(url, TRANSCRIBE, { file: third });
    expect(retried.errors).toBeUndefined();
    expect((await waitForState(url, retried.data.transcribeRecording.id, ['DONE'])).state).toBe('DONE');
  });
});

describe('file IDs', () => {
  it.each(['nothing', '../../etc/passwd', '/etc/passwd', 'a/b', '..%2F..%2Fetc%2Fpasswd', '%2Fetc%2Fpasswd', '..', ''])(
    '%j is FILE_NOT_FOUND',
    async (file) => {
      const { url } = await startServer();

      const recording = await graphql(url, TRANSCRIBE, { file });
      const sheet = await graphql(url, READ_SHEET, { files: [file] });

      expect(recording.errors?.[0].extensions?.code).toBe('FILE_NOT_FOUND');
      expect(sheet.errors?.[0].extensions?.code).toBe('FILE_NOT_FOUND');
    },
  );

  it('can be used by one job only, while it runs and after it ended', async () => {
    const { url } = await startServer();
    const file = await uploaded(url, 'slow.mp3');
    const first = await graphql(url, TRANSCRIBE, { file });
    await waitForState(url, first.data.transcribeRecording.id, ['RUNNING']);

    const while_ = await graphql(url, TRANSCRIBE, { file });
    await graphql(url, CANCEL, { id: first.data.transcribeRecording.id });
    const after = await graphql(url, TRANSCRIBE, { file });

    expect(while_.errors?.[0].extensions?.code).toBe('FILE_NOT_FOUND');
    expect(after.errors?.[0].extensions?.code).toBe('FILE_NOT_FOUND');
  });

  it('is not repeated within one list', async () => {
    const { url } = await startServer();
    const file = await uploaded(url, 'piece.pdf');

    const result = await graphql(url, READ_SHEET, { files: [file, file] });

    expect(result.errors?.[0].extensions?.code).toBe('FILE_NOT_FOUND');
    expect((await graphql(url, READ_SHEET, { files: [file] })).errors).toBeUndefined();
  });

  it('is not the ID of a result file', async () => {
    const { url } = await startServer();
    const id = await transcribe(url, 'song.mp3');
    const job = await waitForState(url, id, ['DONE'], 'result { ... on RecordingScore { backingUrl } }');
    const backing = job.result.backingUrl.replace('/files/', '');

    const result = await graphql(url, TRANSCRIBE, { file: backing });

    expect(result.errors?.[0].extensions?.code).toBe('FILE_NOT_FOUND');
  });

  it('is needed at least once for readSheetMusic, and at most 200 times', async () => {
    const { url } = await startServer();

    const none = await graphql(url, READ_SHEET, { files: [] });
    const many = await graphql(url, READ_SHEET, { files: Array.from({ length: 201 }, (_, i) => `id-${i}`) });

    expect(none.errors?.[0].extensions?.code).toBe('BAD_USER_INPUT');
    expect(many.errors?.[0].extensions?.code).toBe('TOO_MANY_FILES');
  });
});

describe('limits', () => {
  it('shows the limits of the server', async () => {
    const { url } = await startServer({ maxQueue: 3, keepMinutes: 7, maxWaitingBytes: 1234 });

    const result = await graphql(url, '{ limits { seconds fileBytes files queue keepMinutes waitingBytes } }');

    expect(result.data.limits).toEqual({
      seconds: 600,
      fileBytes: 200 * 1024 ** 2,
      files: 200,
      queue: 3,
      keepMinutes: 7,
      waitingBytes: 1234,
    });
  });
});
