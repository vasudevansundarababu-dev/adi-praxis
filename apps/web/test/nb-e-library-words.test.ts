import { describe, expect, it } from 'vitest';
import { marksWords, metWords, publishedWords } from '../components/policy/library-screen';

/** TASK-NB Phase E: the library screen's words for the owner's marks, judged-only rules and publish warnings. */
describe('library screen words (Phase E)', () => {
  it('says the owner\'s marks on a rule', () => {
    expect(marksWords(['universal', 'guidance'])).toBe('Universal (applies to every case in scope) · Guidance (not graded)');
    expect(marksWords(undefined)).toBe('');
  });
  it('says a judged-only rule (D31) is judged only, and a graded rule\'s met in words', () => {
    expect(metWords({ kind: 'record', judged: 'whether the agent explained it' })).toBe('judged only: whether the agent explained it');
    expect(metWords({ kind: 'case', met: { fact: 'id_verified', op: 'eq', value: true } })).toBe('id verified = true');
    expect(metWords(null)).toBe('not graded');
  });
  it('counts mark warnings apart from value gaps; the value-gap words are unchanged', () => {
    expect(publishedWords(3, false, 0, 2)).toBe('Published revision 3. 2 warnings about the owner\'s rule marks, listed below.');
    expect(publishedWords(2, false, 7)).toBe('Published revision 2. 7 warnings: a value the fact catalog doesn\'t list, in a version a later approved version supersedes. Those versions ship as they were approved; the latest version of each rule is checked in full.');
  });
});
