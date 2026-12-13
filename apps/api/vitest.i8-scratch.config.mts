import { defineConfig } from 'vitest/config';

/** I8 on a disposable scratch database on 55442: the I3 to I7 scratch tests plus the setup document upload test. */
export default defineConfig({
  test: {
    include: ['test/studio-v4-release.scratch.ts', 'test/v4-screens.test.ts', 'test/studio-shared-release-contract.test.ts', 'test/c4-console-oidc.test.ts', 'test/i7-task-authoring.scratch.ts', 'test/g3g-setup-documents.scratch.ts', 'test/i8-approve-export.scratch.ts'],
    environment: 'node',
    fileParallelism: false,
  },
});
