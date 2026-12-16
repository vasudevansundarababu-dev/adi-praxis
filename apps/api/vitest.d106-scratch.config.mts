import { defineConfig } from 'vitest/config';

// D-106 scratch run: pure rule-source checks, no database and no global setup.
export default defineConfig({ test: { include: ['test/d106-clause.scratch.ts'], fileParallelism: false } });
