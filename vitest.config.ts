import { defineConfig } from 'vitest/config';

export default defineConfig({
  // A job runs in a separate thread, which takes a moment to start.
  // The end to end tests of one file at a time, so that the ports of closed servers are not met again by another file.
  test: { environment: 'node', testTimeout: 30_000, hookTimeout: 30_000, fileParallelism: false },
});
