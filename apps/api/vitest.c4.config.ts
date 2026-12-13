import { defineConfig } from 'vitest/config';

// C4 runs entirely in memory. The regular API suite applies migrations to PostgreSQL.
export default defineConfig({
  test: { include: ['test/c4-console-oidc.test.ts'] },
});
