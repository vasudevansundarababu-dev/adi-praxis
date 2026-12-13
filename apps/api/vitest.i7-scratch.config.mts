import { defineConfig } from 'vitest/config';

/** I7 on a disposable scratch database on 55442: the I3 and I4 scratch tests plus the I7 task authoring test. */
export default defineConfig({
  test: {
    include: ['test/studio-v4-release.scratch.ts', 'test/v4-screens.test.ts', 'test/studio-shared-release-contract.test.ts', 'test/c4-console-oidc.test.ts', 'test/i7-task-authoring.scratch.ts'],
    environment: 'node',
    fileParallelism: false,
  },
});
