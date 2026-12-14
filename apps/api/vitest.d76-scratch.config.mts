import { defineConfig, mergeConfig } from 'vitest/config';
import previous from './vitest.g3g-scratch.config.mts';

export default mergeConfig(previous, defineConfig({ test: { include: ['test/d76-jd-list.scratch.ts', 'test/g3h-project-demographics-jd.scratch.ts'] } }));
