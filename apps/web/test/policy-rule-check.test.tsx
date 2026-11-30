import { POLICY_PAGE_HELP, POLICY_TAB_HELP } from '@praxis/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { questionSheet, RuleCheckPanel, type RuleCheckData } from '@/components/policy/rule-check-panel';
import { a11yProblems } from './a11y';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/projects/p1/policy' }));

/**
 * E-012 §3.4 (owner, 28 Nov 2026): the rule check on the Review rules tab, for the PM. The system's fixes, the PM's list
 * and one batched list of plain-language questions (one choice each) copied in one go. Nothing here blocks the expert.
 */
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
const DATA: RuleCheckData = {
  package: { id: 'kyc-judgment-openenv.rule-check', version: 1, sha256: '118d97a525c3b9dead87859c900ef9b6f8b9b452d0047aa8800b190a84416ed8', publisher: 'authoring-copy', catalog: 'kyc-judgment-openenv.facts@1', catalogId: 'kyc-judgment-openenv.facts', projectCatalog: 'kyc-judgment-openenv.facts' },
  checked: 3,
  willFix: [{ ruleId: 'r1', ruleKey: 'R-CA-1', title: 'California', fixes: ['When it applies: governing state “California” is written as its code “CA”, the value the cases carry.'] }],
  pm: [{ ruleId: 'r2', ruleKey: 'R-NO-DATE', title: 'No date', state: 'DRAFT', code: 'no_in_force_date', words: 'No date it is in force from, on the rule or its document.', action: 'Set the in-force date of “Bank rules” on the Documents tab (it covers every rule from that document).' }],
  questions: [{ id: 'q-1', ruleIds: ['r3'], ruleKeys: ['R-TEEN'], code: 'never_applies', question: 'R-TEEN can never apply as written. When should it apply?', choices: ['When product is “teen_joint”', 'Something else (please say)'] }],
};

describe('E-012 §3.4: the rule check for the PM', () => {
  it('shows the system’s fixes, the PM’s list and the questions, with the package it checked against', () => {
    const m = renderToStaticMarkup(<RuleCheckPanel projectId="p1" initial={DATA} />);
    const t = text(m);
    expect(t).toContain('Checked 3 rules against kyc-judgment-openenv.facts@1 (rule-check package v1');
    expect(t).toContain('a copy kept here until Studio publishes it');
    expect(t).toContain('Fixed by the system when the rule opens (1)');
    expect(t).toContain('R-CA-1 : When it applies: governing state “California” is written as its code “CA”');
    expect(t).toContain('For the PM: fixes the system can’t make for certain (1)');
    expect(m).toContain('href="/projects/p1/policy/rules/r2"');
    expect(t).toContain('Set the in-force date of “Bank rules” on the Documents tab');
    expect(t).toContain('Questions for the expert (1)');
    expect(t).toContain('Copy all 1 questions');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('says what fills each list when it is empty, and loads without data first', () => {
    const empty = text(renderToStaticMarkup(<RuleCheckPanel projectId="p1" initial={{ ...DATA, willFix: [], pm: [], questions: [] }} />));
    expect(empty).toContain('Nothing waiting');
    expect(empty).toContain('Nothing for you to fix');
    expect(empty).toContain('No questions.');
    expect(text(renderToStaticMarkup(<RuleCheckPanel projectId="p1" />))).toContain('Loading the rule check');
  });

  it('D-144: a package made from the project’s own catalog, and a project with no catalog yet', () => {
    const own = text(renderToStaticMarkup(<RuleCheckPanel projectId="p1" initial={{ ...DATA, package: { id: 'project:test-aml-uc2.facts', version: 1, sha256: 'a'.repeat(64), publisher: 'project', catalog: 'test-aml-uc2.facts@1', catalogId: 'test-aml-uc2.facts', projectCatalog: 'test-aml-uc2.facts' } }} />));
    expect(own).toContain('Checked 3 rules against test-aml-uc2.facts@1');
    expect(own).toContain('made from this project’s fact catalog: Studio has no check package for it yet, so no value is changed to a code');
    expect(own).not.toContain('a different fact catalog');
    const m = renderToStaticMarkup(<RuleCheckPanel projectId="p1" initial={{ ...DATA, package: null }} />);
    expect(text(m)).toContain('Checked 3 rules without a fact catalog: the in-force date and library details are checked, but not “when it applies”. Load the fact catalog on the Facts tab.');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('the question sheet: one numbered question, one lettered choice per line', () => {
    expect(questionSheet(DATA.questions)).toBe('1. R-TEEN can never apply as written. When should it apply?\n   a) When product is “teen_joint”\n   b) Something else (please say)');
  });

  it('help: the rule check term (E-012 §6) and the Review rules tab say what it does, with an example', () => {
    expect(POLICY_PAGE_HELP).toContain('RULE CHECK. A check that the rule can be used in a run: it has an in-force date, its condition uses known facts, and it reads as "applies when".');
    expect(POLICY_PAGE_HELP).toContain('It suggests a fix; you decide.');
    expect(POLICY_TAB_HELP.review).toContain('The rule check above the queue runs on every rule first');
  });
});
