import { readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const words = ['alert', 'sar', 'kyc', 'kyb', 'aml', 'custodian', 'ugma', 'structuring', 'cve', 'patch', 'campaign', 'creative'];
const term = new RegExp(`(?<![a-z0-9])(?:${words.join('|')})(?![a-z0-9])`, 'gi');
const excludedDirectories = new Set(['data', 'domain-packs', 'fixtures', 'node_modules', 'plugins', 'test', 'tests']);

function findTerms(file: string, source: string) {
  return source.split(/\r?\n/).flatMap((line, index) =>
    [...line.matchAll(term)].map(([word]) => `${file}:${index + 1}: ${word}`));
}

function inspectDirectory(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return excludedDirectories.has(entry.name) ? [] : inspectDirectory(path);
    if (!entry.isFile() || /\.(?:test|spec)\./.test(entry.name) || !/\.(?:[cm]?[jt]s|[jt]sx)$/.test(entry.name)) return [];
    return findTerms(relative(root, path), readFileSync(path, 'utf8'));
  });
}

describe('REQ-G3 Benchmark v3 core stays domain-neutral', () => {
  it('REQ-G3 checks every configured core directory', () => {
    const directories = readFileSync(resolve(root, 'docs/benchmark-v3/CORE-PATHS.txt'), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    expect(directories.length).toBeGreaterThan(0);
    const matches = directories.flatMap((directory) => {
      const target = resolve(root, directory);
      const local = relative(root, target);
      expect(local && !local.startsWith('..') && !isAbsolute(local), directory).toBe(true);
      return inspectDirectory(target);
    });
    expect(matches).toEqual([]);
  });

  it('REQ-G3 reports a term with its file and line, ignoring unrelated substrings', () => {
    const source = 'function callback() {}\nconst topic_AlErT = 0;\nconst marvelous = 1;';
    expect(findTerms('example.ts', source)).toEqual(['example.ts:2: AlErT']);
  });
});
