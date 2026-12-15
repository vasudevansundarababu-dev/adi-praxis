import { defineConfig } from 'vitest/config';

// M4 scratch run: the file makes and drops its own database (M4_AUTHORING_SCRATCH_ADMIN_URL).
export default defineConfig({ test: { include: ['test/m4-calibration-labelling.scratch.ts'], fileParallelism: false, testTimeout: 60_000, hookTimeout: 120_000 } });
