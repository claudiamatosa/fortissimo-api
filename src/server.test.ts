import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express, { type Express } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerError } from './server.ts';
import { captureLog } from './test/log.ts';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  vi.restoreAllMocks();
});

/** Serves the app on a free port, with `answerError` last, as server.ts does, and returns the address. */
async function serve(app: Express): Promise<string> {
  app.use(answerError);
  const http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  closers.push(
    () =>
      new Promise((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  );
  return `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
}

describe('answerError', () => {
  it('logs the method and the pattern of the route for a response with 500, never the path that a client chose', async () => {
    const lines = captureLog();
    const app = express();
    app.get('/items/:name', () => {
      throw new Error('Out of nowhere.');
    });
    const url = await serve(app);

    const response = await fetch(`${url}/items/SECRET-NAME`);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Something went wrong.' });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('GET /items/:name ended with 500: Error: an unexpected error');
    expect(lines[0]).not.toContain('SECRET');
  });

  it('logs "a request" for an error outside a route', async () => {
    const lines = captureLog();
    const app = express();
    app.use((_req, _res, next) => next(new Error('Out of nowhere.')));
    const url = await serve(app);

    const response = await fetch(`${url}/SECRET-PATH`, { method: 'POST' });

    expect(response.status).toBe(500);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('A POST request ended with 500: Error: an unexpected error');
    expect(lines[0]).not.toContain('SECRET');
  });

  it('ends the connection with one log line, and prints nothing else, for an error after the response started', async () => {
    const lines = captureLog();
    const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = express();
    // Outside the environment "test", the default handler of Express prints the stack of the error.
    app.set('env', 'production');
    app.get('/half/:name', (_req, res, next) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('part of a body');
      next(new Error('Late SECRET failure.'));
    });
    const url = await serve(app);

    // The connection ends before the body does, whether or not the headers arrived first.
    const outcome = await fetch(`${url}/half/SECRET-NAME`)
      .then((response) => response.text())
      .then(
        () => 'whole',
        () => 'cut',
      );

    expect(outcome).toBe('cut');
    expect(printed).not.toHaveBeenCalled();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      'GET /half/:name ended with an error after the response started: Error: an unexpected error',
    );
    expect(lines[0]).not.toContain('SECRET');
  });
});
