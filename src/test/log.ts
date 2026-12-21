import { beforeEach } from 'vitest';
import { setLogWriter } from '../log.ts';

/** Collects what the server logs from now on, until the next test starts. */
export function captureLog(): string[] {
  const lines: string[] = [];
  setLogWriter((line) => lines.push(line));
  return lines;
}

// Set up for every test file (vitest.config.ts): the log of a server in a test is dropped, so that the output of the
// tests stays clean. A test that checks the log calls `captureLog`.
beforeEach(() => {
  setLogWriter(() => {});
});
