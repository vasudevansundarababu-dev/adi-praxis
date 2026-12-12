import { defineConfig } from 'vitest/config';

// Unit and render tests only. They run on the developer's machine; no browser is started.
export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: { include: ['test/**/*.test.{ts,tsx}'], environment: 'happy-dom' },
});
