import path from 'node:path';
import tailwind from '@tailwindcss/postcss';
import { defineConfig } from 'vite';

// The sample page for the owner's check. It runs on this computer only, on its own port in the new build's range.
export default defineConfig({
  root: path.resolve(__dirname),
  esbuild: { jsx: 'automatic' },
  css: { postcss: { plugins: [tailwind()] } },
  server: { host: '127.0.0.1', port: 19110, strictPort: true },
});
