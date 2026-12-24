import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '../../.tmp');
const LOG_LINE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /;
let dataDir: string | undefined;
let child: ChildProcess | undefined;

afterEach(async () => {
  // A server that a failed test left running is ended.
  if (child && child.exitCode === null) child.kill('SIGKILL');
  child = undefined;
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
  dataDir = undefined;
});

describe('main.ts', () => {
  it('writes the start line as a line of the log, on standard error, and nothing else up to a stop', async () => {
    await mkdir(root, { recursive: true });
    dataDir = await mkdtemp(join(root, 'main-'));
    const server = spawn(process.execPath, [join(import.meta.dirname, '../../src/main.ts')], {
      env: { ...process.env, PORT: '0', ENGINE: 'stand-in', DATA_DIR: dataDir, NODE_ENV: 'production' },
    });
    child = server;
    let out = '';
    let err = '';
    server.stdout.on('data', (chunk) => {
      out += chunk;
    });
    const started = new Promise<void>((resolve) => {
      server.stderr.on('data', (chunk) => {
        err += chunk;
        if (err.includes('listening')) resolve();
      });
    });
    await started;
    server.kill('SIGTERM');
    const [code] = await once(server, 'exit');

    expect(code).toBe(0);
    expect(out).toBe('');
    const lines = err.split('\n').filter((line) => line !== '');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(LOG_LINE);
    expect(lines[0]).toContain('fortissimo-api is listening on port');
  });
});
