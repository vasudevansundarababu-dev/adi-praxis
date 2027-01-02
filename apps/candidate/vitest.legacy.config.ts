import { defineConfig } from 'vitest/config';
import base from './vitest.config';

// Retired tests (owner, 1 Jan 2027): they cover the SME app's pre-V4 editors. Kept, not deleted; the default
// `vitest run` never collects them. Run with `npx vitest run --config vitest.legacy.config.ts`. See TEST-AUDIT.md.
export default defineConfig({ ...base, test: { ...base.test, include: ['test-legacy/**/*.test.{ts,tsx}'], passWithNoTests: false } });
