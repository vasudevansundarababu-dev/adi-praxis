import { defineConfig, mergeConfig } from 'vitest/config';
import previous from './vitest.g3g-scratch.config.mts';

export default mergeConfig(previous, defineConfig({ test: { include: ['test/g3h-project-demographics-jd.scratch.ts'] } }));
