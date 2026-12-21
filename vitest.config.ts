import { defineConfig } from 'vitest/config';

export default defineConfig({
  // A job runs in a thread of its own, which takes a moment to start.
  test: { environment: 'node', testTimeout: 30_000, hookTimeout: 30_000 },
});
