import { defineConfig, mergeConfig } from 'vitest/config';
import previous from './vitest.g3g-scratch.config.mts';

export default mergeConfig(previous, defineConfig({ test: { include: ['test/d74-passport-check.scratch.ts', 'test/synthetic-scan.test.ts', 'test/sme-profile.test.ts'] } }));
