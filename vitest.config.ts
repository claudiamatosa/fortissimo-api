import { defineConfig } from 'vitest/config';

export default defineConfig({
  // A job runs in a separate thread, which takes a moment to start.
  // The end to end tests of one file at a time, so that the ports of closed servers are not met again by another file.
  // The log of a server in a test is dropped (src/test/log.ts).
  test: {
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
    setupFiles: ['src/test/log.ts'],
  },
});
