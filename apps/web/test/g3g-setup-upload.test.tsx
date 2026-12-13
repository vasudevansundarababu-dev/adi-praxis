import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { sectionNames } from '../components/projects/setup/v4-project-setup';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

/** G3g: Project Setup's upload takes Word and PDF as well as text and Markdown, and says which sections it found. */
it('G3g names the sections a document offers, its own numbers and headings, and never invents numbering', () => {
  expect(sectionNames([{ number: '1', text: 'Scope' }, { heading: 'Review thresholds', text: 'A second review.' }, { number: '2.1', heading: 'Limits', text: 'x' }]))
    .toBe('Sections you can name in the rule box: 1; Review thresholds; 2.1 Limits.');
  expect(sectionNames([{ text: 'A document with no numbers or headings.' }]))
    .toMatch(/no numbered sections or headings.*type the words of the clause/);
  const many = Array.from({ length: 15 }, (_, i) => ({ number: String(i + 1), text: 'x' }));
  expect(sectionNames(many)).toMatch(/; 12; and 3 more\.$/);
});

it('G3g sends every upload to the API, which reads Word, PDF, text and Markdown; nothing is read in the browser', () => {
  const source = readFileSync(new URL('../components/projects/setup/v4-project-setup.tsx', import.meta.url), 'utf8');
  expect(source).toContain('`${endpoint}/documents`');
  expect(source).not.toMatch(/file\.text\(\)/);
  for (const kind of ["name: 'Word', endings: ['.docx']", "name: 'PDF', endings: ['.pdf']", "name: 'Text', endings: ['.txt']", "name: 'Markdown', endings: ['.md']"]) {
    expect(source).toContain(kind);
  }
  expect(source).toContain('maxBytes={10 * 1024 * 1024}');
});
