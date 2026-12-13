import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/studio-v4-release.scratch.ts', 'test/v4-screens.test.ts', 'test/studio-shared-release-contract.test.ts', 'test/c4-console-oidc.test.ts'],
    environment: 'node',
  },
});
