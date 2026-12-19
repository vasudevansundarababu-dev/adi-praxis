import { defineConfig } from 'vitest/config';

/** 20 Dec 2026: library import, new Setup and new SME authoring, on a disposable scratch database only (no global setup). */
export default defineConfig({
  test: {
    include: ['test/authoring-setup-sme.scratch.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 300_000,
  },
});
