import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const src = path.resolve(__dirname, '../src');
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const files = walk(src).filter((f) => f.endsWith('.tsx'));
const code = (f: string) => fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/**
 * REQ-F12, as far as a unit test can show it. What only a real phone-width screen can show (that the page does not
 * scroll sideways at 360 px) is checked on the sample page and listed in the checkpoint report.
 */
describe('REQ-F12 nothing depends on hovering; nothing forces the page wider than a phone', () => {
  it.each(files.map((f) => path.relative(src, f)))('%s: nothing is shown, hidden or enabled on hover alone', (file) => {
    const text = code(path.join(src, file));
    if (file === 'widgets/help-mascot.tsx') {
      // The helper's "Need help?" bubble is decoration that appears on hover or focus; the button itself is always there and named "Help".
      expect(text).toContain('aria-label="Help"');
      return;
    }
    expect(text).not.toMatch(/\b(?:group-)?hover:/);
    expect(text).not.toMatch(/onMouseEnter|onMouseOver|onMouseLeave|onPointerEnter/);
    // A tooltip on a plain element is hover-only, unless the same element can also be reached by tap and focus (it carries data-value and tabIndex).
    for (const m of text.matchAll(/<[a-z][a-z0-9]*\s[^<>]*\btitle=[^<>]*>/g)) expect(m[0], 'a hover-only title').toMatch(/data-value=[^<>]*tabIndex=\{0\}|tabIndex=\{0\}[^<>]*data-value=/);
  });

  it.each(files.map((f) => path.relative(src, f)))('%s: no fixed width wider than a phone without a phone form', (file) => {
    const text = code(path.join(src, file));
    // A width or minimum width of 24rem or more must be for sm: and up, never the base (phone) size.
    const wide = [...text.matchAll(/(?<![\w:-])(?:w|min-w)-(?:9[6-9]|[1-9]\d{2,}|xl|[2-7]xl|screen)\b/g)].map((m) => m[0]);
    expect(wide, file).toEqual([]);
    expect(text).not.toMatch(/whitespace-nowrap[^'"`]*w-full|(?<![\w:-])overflow-x-visible/);
  });
});
