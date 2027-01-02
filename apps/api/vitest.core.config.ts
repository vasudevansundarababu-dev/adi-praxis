import { readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';
import base from './vitest.config';

// Core regression suite: only the files listed in test/CORE-REGRESSION.txt (one path per line, relative to apps/api,
// '#' starts a comment). Same database, Redis and global setup as the full suite. See TEST-AUDIT.md at the repo root.
const list = readFileSync(path.resolve(import.meta.dirname, 'test/CORE-REGRESSION.txt'), 'utf8')
  .split('\n')
  .map((line) => line.replace(/#.*/, '').trim())
  .filter(Boolean);

export default defineConfig({ ...base, test: { ...base.test, include: list } });
