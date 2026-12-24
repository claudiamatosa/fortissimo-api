import { defineConfig } from 'vitest/config';

/**
 * The tests with the real models, which run only with REAL_FILES set to a folder of files (`npm run test:real`). The
 * models are downloaded once to MODELS_DIR.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/real/**/*.test.ts'],
    // Thirty minutes for each song, which runs three times: the models may be downloaded first, and separation is slow on a processor.
    testTimeout: 1_800_000,
    hookTimeout: 600_000,
    fileParallelism: false,
    // The seconds and the memory of each job are printed for passing tests too.
    silent: false,
    reporters: ['verbose'],
    // The memory is measured after a collection, which is possible only in a process started with this flag.
    execArgv: ['--expose-gc'],
  },
});
