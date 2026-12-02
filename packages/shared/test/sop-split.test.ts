import { describe, expect, it } from 'vitest';
import { MAX_SOPS_PER_FILE, NO_SOPS_FOUND, sopChoiceProblems, sopSections, splitSops, type SopChoice } from '../src';

/**
 * D-186 (A2; 2 Dec 2026): one file holding several SOPs is split at the lines headed by an SOP id. Synthetic TEST text.
 */
const FILE = [
  'TEST bank SOPs for US-SCN-06 (synthetic). Read with the triage rules.',
  '',
  'SOP-L1-TRIAGE — Level 1 alert triage (steps 1–7)',
  'Step 1. Open the alert and check the window.',
  'PIL-TRG-US-01. For scenario US-SCN-06-P2P, the trigger is met when there are at least 8 qualifying incoming P2P payments from at least 5 verified senders.',
  'Step 2. See ESC-02 — when the trigger is met.',
  '',
  '## ESC-02: Level 2 escalation',
  'Route the alert to Level 2 with the evidence.',
  'ESC-02.1 Attach the payment history.',
  '```',
  'ESC-99 — inside a code block, not a heading',
  '```',
  '',
  '**ESC-03.** Urgent routing with approved backup',
  'Use the approved backup queue when the primary is closed.',
  '',
  'ESC-04',
  'Designated reviewer and evidence request.',
  '',
].join('\n');

const choose = (ids: Record<number, [string, string]>): SopChoice[] => Object.entries(ids).map(([i, [sopId, title]]) => ({ index: Number(i), sopId, title }));

describe('D-186: the SOP headings in one file', () => {
  it('finds each line that starts with an SOP id and a short title, as a plain line, a Markdown heading or in bold', () => {
    const hs = splitSops(FILE);
    expect(hs.map((h) => [h.index, h.line, h.sopId, h.title])).toEqual([
      [0, 3, 'SOP-L1-TRIAGE', 'Level 1 alert triage (steps 1–7)'],
      [1, 8, 'ESC-02', 'Level 2 escalation'],
      [2, 15, 'ESC-03', 'Urgent routing with approved backup'],
      [3, 18, 'ESC-04', ''],
    ]);
    // Not headings: a rule's numbered sentence, an id in the middle of a line, a sub-step number, a code block.
    expect(FILE.slice(hs[0]!.start).startsWith('SOP-L1-TRIAGE — ')).toBe(true);
    expect(hs[0]!.preview).toBe('Step 1. Open the alert and check the window. PIL-TRG-US-01. For scenario US-SCN-06-P2P, the trigger is met when there are at least 8 qualifying incoming P2P…');
    expect(hs[3]).toMatchObject({ bodyChars: 'Designated reviewer and evidence request.'.length, preview: 'Designated reviewer and evidence request.' });
    expect(splitSops('No SOP here.\nSee ESC-02 for the escalation.')).toEqual([]);
    // Windows line ends, and a Markdown heading's closing marks.
    expect(splitSops('## SOP-A-01 – First ##\r\nDo this.\r\n\r\nSOP-B-02 - Second\r\nDo that.\r\n').map((h) => [h.sopId, h.title, h.bodyChars])).toEqual([
      ['SOP-A-01', 'First', 8],
      ['SOP-B-02', 'Second', 8],
    ]);
  });

  it('each ticked SOP runs from its heading to the next ticked one; an unticked heading stays in the SOP above it', () => {
    const hs = splitSops(FILE);
    const all = sopSections(FILE, hs, [0, 1, 2, 3]);
    expect(all.map((s) => s.text.split('\n')[0])).toEqual(['SOP-L1-TRIAGE — Level 1 alert triage (steps 1–7)', '## ESC-02: Level 2 escalation', '**ESC-03.** Urgent routing with approved backup', 'ESC-04']);
    expect(all[3]!.text).toBe('ESC-04\nDesignated reviewer and evidence request.');
    const merged = sopSections(FILE, hs, [3, 1]);
    expect(merged.map((s) => s.index)).toEqual([1, 3]);
    expect(merged[0]!.text).toContain('**ESC-03.** Urgent routing with approved backup\nUse the approved backup queue');
    // The text before the first ticked heading is in no SOP.
    expect(merged.some((s) => s.text.includes('SOP-L1-TRIAGE'))).toBe(false);
  });

  it('says what is missing before the SOPs can be added', () => {
    const hs = splitSops(FILE);
    const ok = choose({ 0: ['SOP-L1-TRIAGE', 'Level 1 alert triage'], 1: ['ESC-02', 'Level 2 escalation'], 2: ['ESC-03', 'Urgent routing'], 3: ['ESC-04', 'Designated reviewer'] });
    expect(sopChoiceProblems(hs, ok)).toEqual([]);
    expect(sopChoiceProblems(hs, [])).toEqual(['Tick at least one SOP to add.']);
    expect(sopChoiceProblems([], [])).toEqual([NO_SOPS_FOUND]);
    expect(sopChoiceProblems(hs, choose({ 3: ['ESC-04', ' '] }))).toEqual(['ESC-04 needs a title.']);
    expect(sopChoiceProblems(hs, choose({ 1: ['esc 2', 'Level 2'], 2: ['', 'Urgent'] }))).toEqual([
      '“esc 2” can’t be an SOP id: use capitals, digits and hyphens, starting with a letter, up to 40 characters (TRIAGE-01).',
      'The SOP on line 15 needs an id.',
    ]);
    expect(sopChoiceProblems(hs, choose({ 1: ['ESC-02', 'A'], 2: ['ESC-02', 'B'] }))).toEqual(['2 SOPs have the id ESC-02: give each its own id, or untick all but one.']);
    expect(sopChoiceProblems(hs, choose({ 9: ['ESC-09', 'Gone'] }))).toEqual(['The file has changed since you chose it: choose it again.']);
    // A heading with nothing under it, unless the heading after it is unticked and so stays in it.
    const bare = splitSops('ESC-05 — Empty\nESC-06 — Full\nDo this.');
    expect(sopChoiceProblems(bare, choose({ 0: ['ESC-05', 'Empty'], 1: ['ESC-06', 'Full'] }))).toEqual(['ESC-05 has no text under its heading: untick it, or add its text in the file.']);
    expect(sopChoiceProblems(bare, choose({ 0: ['ESC-05', 'Empty'] }))).toEqual([]);
    const many = splitSops(Array.from({ length: MAX_SOPS_PER_FILE + 1 }, (_, i) => `SOP-${i + 1} — Step\nText.`).join('\n'));
    expect(sopChoiceProblems(many, choose({ 0: ['SOP-1', 'Step'] }))).toEqual([`This file has ${MAX_SOPS_PER_FILE + 1} SOP headings; one file can hold up to ${MAX_SOPS_PER_FILE}. Split it into smaller files.`]);
  });
});
