import { defineConfig } from 'vitest/config';

/** 20 Dec 2026: Admin → Rule libraries, on a disposable scratch database only (no global setup). */
export default defineConfig({
  test: {
    include: ['test/rule-libraries.scratch.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 300_000,
  },
});
