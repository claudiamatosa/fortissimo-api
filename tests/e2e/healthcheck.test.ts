import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { closeServers, startServer } from './server.ts';

const run = promisify(execFile);
const script = join(import.meta.dirname, '../../healthcheck.mjs');

/** The exit code of the health check, with the environment of the container. */
async function check(env: Record<string, string>): Promise<number> {
  try {
    await run(process.execPath, [script], { env: { PATH: process.env.PATH, ...env } });
    return 0;
  } catch (error) {
    return (error as { code: number }).code;
  }
}

const portOf = (url: string) => new URL(url).port;

describe('healthcheck.mjs', () => {
  afterEach(closeServers);

  it('exits 0 when the server responds with 200', async () => {
    const server = await startServer();
    expect(await check({ PORT: portOf(server.url) })).toBe(0);
  });

  it('exits 1 when nothing listens on the port', async () => {
    const server = await startServer();
    const port = portOf(server.url);
    await server.close();
    expect(await check({ PORT: port })).toBe(1);
  });

  it('sends the key, so that a server with a key is healthy', async () => {
    const server = await startServer({ apiKey: 'secret' });
    expect(await check({ PORT: portOf(server.url), API_KEY: 'secret' })).toBe(0);
  });

  it('exits 1 without the key or with a wrong one', async () => {
    const server = await startServer({ apiKey: 'secret' });
    expect(await check({ PORT: portOf(server.url) })).toBe(1);
    expect(await check({ PORT: portOf(server.url), API_KEY: 'wrong' })).toBe(1);
  });
});
