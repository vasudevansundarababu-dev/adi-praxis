import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrast, HELPER_NAMES, theme, THEME_NAMES, typefaces } from '../theme/tokens';

const css = fs.readFileSync(path.resolve(__dirname, '../theme/theme.css'), 'utf8');
const block = (selector: RegExp) => {
  const m = selector.exec(css);
  if (!m) throw new Error('The theme file has no such block');
  const body = css.slice(m.index + m[0].length, css.indexOf('}', m.index + m[0].length));
  return Object.fromEntries([...body.matchAll(/--sp-([a-z0-9-]+):\s*(#[0-9a-f]{6});/g)].map((x) => [x[1]!, x[2]!]));
};
const light = block(/:root\s*\{/);
const dark = block(/\.dark,\s*\[data-theme='dark'\]\s*\{/);

describe('REQ-C01 the one theme', () => {
  it('has every named colour of guidelines 8a, in light and in dark', () => {
    const named = ['page', 'panel', 'ink', 'muted', 'line', 'action', 'good', 'attention', 'problem', 'neutral', 'proposed', 'series-1', 'series-2', 'series-3', 'series-4', 'series-5', 'series-6', 'series-7', 'series-8', 'skills'];
    expect([...THEME_NAMES]).toEqual(named);
    for (const name of named) {
      expect(light[name], `light ${name}`).toMatch(/^#[0-9a-f]{6}$/);
      expect(dark[name], `dark ${name}`).toMatch(/^#[0-9a-f]{6}$/);
      expect(css).toContain(`--color-${name}: var(--sp-${name});`);
    }
  });

  it('keeps the values in theme.css and tokens.ts equal, so a value lives in one place', () => {
    for (const name of [...THEME_NAMES, ...HELPER_NAMES]) {
      expect(light[name], `light ${name}`).toBe(theme.light[name]);
      expect(dark[name], `dark ${name}`).toBe(theme.dark[name]);
    }
  });

  it('names the three typefaces: Inter for text, Geist for headings, Geist Mono for numbers', () => {
    expect(typefaces).toEqual({ text: 'Inter', display: 'Geist', numbers: 'Geist Mono' });
    expect(css).toMatch(/--font-sans:[^;]*'Inter'/);
    expect(css).toMatch(/--font-display:[^;]*'Geist'/);
    expect(css).toMatch(/--font-mono:[^;]*'Geist Mono'/);
  });

  it('never uses a status colour as a chart series, or the other way round', () => {
    for (const mode of ['light', 'dark'] as const) {
      const status = ['good', 'attention', 'problem', 'neutral', 'proposed'].map((n) => theme[mode][n as 'good']);
      const series = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => theme[mode][`series-${n}` as 'series-1']);
      expect(new Set(series).size).toBe(8);
      expect(series.filter((s) => status.includes(s))).toEqual([]);
    }
  });

  it.each(['light', 'dark'] as const)('text meets the contrast needed to be read, in %s', (mode) => {
    const t = theme[mode];
    const pairs: Array<[string, string, string]> = [
      ['ink on page', t.ink, t.page], ['ink on panel', t.ink, t.panel],
      ['muted on page', t.muted, t.page], ['muted on panel', t.muted, t.panel],
      ['main button text on action', t['on-action'], t.action],
      ['a link on page', t.action, t.page], ['a link on panel', t.action, t.panel],
      ['problem text on page', t.problem, t.page], ['problem text on panel', t.problem, t.panel],
      ['attention text on panel', t.attention, t.panel], ['good text on panel', t.good, t.panel],
      ['text on the bar', t['on-bar'], t.bar],
    ];
    for (const [what, a, b] of pairs) expect(contrast(a, b), what).toBeGreaterThanOrEqual(4.5);
  });
});
