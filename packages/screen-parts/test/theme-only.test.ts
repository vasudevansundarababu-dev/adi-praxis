import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' ? [] : e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const rel = (f: string) => path.relative(root, f);
const parts = [...walk(path.join(root, 'src')), ...walk(path.join(root, 'sample'))].filter((f) => /\.(tsx?|css|html)$/.test(f));

/** The purple helper's drawing is the character's own image, moved in unchanged; it is the one place colour values sit outside the theme. */
const CHARACTER = 'src/widgets/help-mascot.tsx';
const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

const TAILWIND_PALETTE = ['slate', 'gray', 'zinc', 'neutral', 'stone', 'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal', 'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose'];

describe('REQ-C01 a screen part never sets its own colour, font or spacing', () => {
  it('finds the parts to check', () => {
    expect(parts.length).toBeGreaterThan(30);
  });

  it.each(parts.map(rel))('%s uses theme names only', (file) => {
    const code = withoutComments(fs.readFileSync(path.join(root, file), 'utf8'));
    const found: string[] = [];
    const look = (what: string, pattern: RegExp) => { const m = code.match(pattern); if (m) found.push(`${what}: ${[...new Set(m)].slice(0, 5).join(' ')}`); };
    if (file !== CHARACTER) {
      look('a colour value', /#[0-9a-fA-F]{3,8}\b(?![\w-])/g);
      look('a colour function', /\b(?:rgb|rgba|hsl|hsla|oklch|oklab)\(/g);
      look('an inline style', /\bstyle=\{/g);
      look('a <style> block', /<style[\s>]/g);
    }
    look('a made-up size or colour in a class', /\b[a-z][a-z0-9:-]*-\[[^\]]+\]/g);
    look('a colour from outside the theme', new RegExp(`\\b(?:bg|text|border|fill|stroke|outline|ring|accent|from|via|to|decoration|divide|shadow)-(?:${TAILWIND_PALETTE.join('|')})-\\d{2,3}\\b`, 'g'));
    look('black or white from outside the theme', /\b(?:bg|text|border|fill|stroke|outline)-(?:black|white)\b/g);
    look('a font set by name', /font-family|fontFamily/g);
    if (!file.endsWith('index.html')) look('a typeface named in a part', /['"`](?:Inter|Geist|Geist Mono|Arial|Helvetica)['"`]/g);
    expect(found, file).toEqual([]);
  });

  it('keeps the character drawing to the one file, and that file sets nothing else of its own', () => {
    const code = withoutComments(fs.readFileSync(path.join(root, CHARACTER), 'utf8'));
    const button = code.slice(code.indexOf('export function HelpMascot'));
    expect(button).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(button).not.toMatch(/\b(?:rgb|hsl)a?\(/);
  });

  it('moved the purple helper in unchanged: the drawing equals the one in the SME app', () => {
    const drawing = (code: string) => code.slice(code.indexOf('export function EmberMark'), code.indexOf('export function HelpMascot')).trim();
    const original = fs.readFileSync(path.resolve(root, '../../apps/candidate/components/forge/help-mascot.tsx'), 'utf8');
    const moved = fs.readFileSync(path.join(root, CHARACTER), 'utf8');
    expect(drawing(moved)).toBe(drawing(original));
  });
});

describe('REQ-A01 nothing names a template, project, task, person or use case', () => {
  /** Use-case, template and domain names from the project's own records, spelt in pieces so this file does not hold them. */
  const names = [['a', 'ml'], ['k', 'yc'], ['u', 'c1'], ['u', 'c2'], ['u', 'c3'], ['u', 'c4'], ['k', '1'], ['k', '2'], ['k', '3'], ['k', '4'], ['struc', 'turing'], ['laun', 'dering'], ['sanc', 'tion'], ['ml', 'ro'], ['compli', 'ance'], ['ba', 'nk'], ['custo', 'mer'], ['transac', 'tion'], ['pi', 'lot']].map((p) => p.join(''));
  const everything = walk(root).filter((f) => /\.(tsx?|css|html|json|md)$/.test(f) && !f.endsWith('theme-only.test.ts'));

  it('holds no such name in any file of the package, sample content and tests included', () => {
    const hits: string[] = [];
    for (const f of everything) {
      const text = fs.readFileSync(f, 'utf8').toLowerCase();
      for (const n of names) if (new RegExp(`(?<![a-z0-9])${n}${n.length === 2 ? '(?![a-z0-9])' : ''}`).test(text)) hits.push(`${rel(f)}: ${n}`);
    }
    expect(hits).toEqual([]);
  });

  it('the page frame holds no product name; the product supplies it', () => {
    const frame = fs.readFileSync(path.join(root, 'src/frame/page-frame.tsx'), 'utf8');
    for (const product of ['Studio', 'Authoring', 'RL Gym', 'SME app']) expect(withoutComments(frame)).not.toContain(product);
  });
});

describe('REQ-A10 no browser check is added to any workflow', () => {
  it('this package has no browser-test tool and no workflow of its own', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { devDependencies: Record<string, string>; scripts: Record<string, string> };
    const browserTools = ['playwright', 'puppeteer', 'cypress', 'selenium', 'webdriver'];
    for (const name of [...Object.keys(pkg.devDependencies), ...Object.values(pkg.scripts)]) for (const tool of browserTools) expect(name.toLowerCase()).not.toContain(tool);
    expect(fs.existsSync(path.join(root, '.github'))).toBe(false);
    const workflows = path.resolve(root, '../../.github/workflows');
    for (const f of fs.readdirSync(workflows)) expect(fs.readFileSync(path.join(workflows, f), 'utf8')).not.toContain('screen-parts');
  });
});
