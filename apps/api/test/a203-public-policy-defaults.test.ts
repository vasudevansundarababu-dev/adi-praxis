import { describe, expect, it } from 'vitest';
import { PilotPolicyPublication, PilotPolicySourceIntake, pilotPublicSourceAllowsFamily } from '../src/policy/pilot-publication-manifest';
import * as manifest from '../src/policy/pilot-publication-manifest';

const SOURCE = {
  section: '31 CFR 1020.100(b)(1)(ii)(A)',
  url: 'https://www.govinfo.gov/content/pkg/CFR-2025-title31-vol3/pdf/CFR-2025-title31-vol3-sec1020-100.pdf',
  label: 'industry practice default, pending SME confirmation',
  retrieved_on: '2026-12-08',
} as const;
const PIN = {
  raw_sha256: '0f4cc165af82510e4ef453740a716b58d8eb76f1da5679ace8f7ce483b02e91f',
  text_sha256: '6960e70eb4bcade761d68c1c000d31af62c6ba6ef4932ff140b376ad84c37415',
};
const TYPE = 'K1-CIP-OPENER';
const PROJECT = '6f932cc4-0601-4520-aa3b-ed17b375e304';
const QUOTE = '(ii) An individual who opens a new\naccount for:\n(A) An individual who lacks legal ca-\npacity, such as a minor; or';
const CONDITION = { fact: 'application__opener_authority_kind', op: 'eq', value: 'acting_for_person_lacking_legal_capacity' };
const BODY = {
  title: `CIP identity of account opener (${SOURCE.label})`,
  requirement: `Identify the individual opening the account on behalf of a person who lacks legal capacity as the CIP customer for this branch. Verify the opener's identity and record the authority evidence. (${SOURCE.label})`,
  requirementType: 'obligation',
  applicability: { actors: ['agent'], actions: ['verify_customer_identity'] },
  condition: CONDITION,
  effective: { from: '2026-12-08', conditionText: SOURCE.label },
  library: { kind: 'regulation', issuer: 'federal', jurisdiction: 'US', subject: 'party',
    scope: { process: 'account_opening', customer_types: ['individual'] }, effect: 'obligation', effectiveMode: 'from_date' },
};
const row = {
  rule_id: TYPE, source_intake_sha256: '5'.repeat(64), ...PIN,
  locator: SOURCE.section, start_char: 4973, quote: QUOTE, body: BODY,
  public_default: { ...SOURCE, owner_gap_ref: TYPE, clause_id: 'K1-TRIAGE-OPENER', project_values: { revision: 1, sha256: '3'.repeat(64) } },
};

function parseRule(rule: object, family = 'kyc-k1') {
  return PilotPolicyPublication.safeParse({
    schema_version: 'adi.forge.pilot-source-policy.v1',
    family, project_id: PROJECT, bundle_sha256: '1'.repeat(64), requirements_sha256: '2'.repeat(64),
    clauses: { 'K1-TRIAGE-OPENER': TYPE }, blocking_gaps: [], rules: [rule],
  });
}

describe('REQ-I5 REQ-R2 A203 exact pilot public defaults', () => {
  it('accepts the exact federal CIP raw/native pin for K1 and refuses changed bytes or K2 reuse', () => {
    const intake = {
      source_class: 'public_a141', file_name: 'cip-customer.pdf', format: 'pdf', title: 'Bank CIP definitions',
      jurisdiction: 'US', ...PIN, public_authority: SOURCE,
    };
    expect(PilotPolicySourceIntake.safeParse(intake).success).toBe(true);
    expect(PilotPolicySourceIntake.safeParse({ ...intake, raw_sha256: '0'.repeat(64) }).success).toBe(false);
    expect(PilotPolicySourceIntake.safeParse({ ...intake, text_sha256: '0'.repeat(64) }).success).toBe(false);
    expect(PilotPolicySourceIntake.safeParse({ ...intake, public_authority: { ...SOURCE, url: 'https://example.com/altered.pdf' } }).success).toBe(false);
    expect(pilotPublicSourceAllowsFamily(SOURCE.section, 'kyc-k1')).toBe(true);
    expect(pilotPublicSourceAllowsFamily(SOURCE.section, 'kyc-k2')).toBe(false);
  });

  it('accepts only the labelled exact publication shape in the eligible family', () => {
    expect(parseRule(row).success).toBe(true);
    expect(parseRule(row, 'kyc-k2').success).toBe(false);
    expect(parseRule({ ...row, public_default: { ...row.public_default, label: 'bank policy' } }).success).toBe(false);
    expect(parseRule({ ...row, public_default: { ...row.public_default, project_values: undefined } }).success).toBe(false);
  });

  it('checks the source excerpt, case authority predicate and prohibition on proprietary behavior', () => {
    const parsed = parseRule(row);
    if (!parsed.success) throw parsed.error;
    const exact = parsed.data.rules[0]!;
    expect(manifest.a203PublicDefaultMatches(parsed.data.family, exact)).toBe(true);
    expect(manifest.a203PublicDefaultMatches(parsed.data.family, { ...exact, start_char: exact.start_char + 1 })).toBe(false);
    expect(manifest.a203PublicDefaultMatches(parsed.data.family, { ...exact, quote: `${exact.quote} changed` })).toBe(false);
    expect(manifest.a203PublicDefaultMatches(parsed.data.family, { ...exact, body:{ ...exact.body, condition: null } })).toBe(false);
    expect(manifest.a203PublicDefaultMatches(parsed.data.family, { ...exact, body:{ ...exact.body, requirement: 'A score of 80 always means High Risk.' } })).toBe(false);
  });
});

describe('REQ-I5 A203 bounded publisher-original exception', () => {
  const ach = {
    section: 'Schwab MoneyLink Terms §15 — Transfers To and From Third-Party Accounts',
    raw_sha256: '8159131627d3bc6e2ea0f0919f2525a3b52e4dd3cf73d1624af4b1dfa9b3f1c5',
    text_sha256: 'b85ec666fd9525ee4bed2681339e24376f35d5c99e169e3b94d8099099019f6b',
  } as const;
  it('raises no general file limit and admits only the exact publisher document in K1', () => {
    expect(manifest.pilotSourcePageLimit(ach.section, ach, 'kyc-k1', 20)).toBe(24);
    expect(manifest.pilotSourcePageLimit(ach.section, ach, 'kyc-k2', 20)).toBe(20);
    expect(manifest.pilotSourcePageLimit(ach.section, { ...ach, raw_sha256: '0'.repeat(64) }, 'kyc-k1', 20)).toBe(20);
    expect(manifest.pilotSourcePageLimit(ach.section, { ...ach, text_sha256: '0'.repeat(64) }, 'kyc-k1', 20)).toBe(20);
    expect(manifest.pilotSourcePageLimit(undefined, ach, 'kyc-k1', 20)).toBe(20);
  });
});

describe('REQ-I5 A203 California publisher and excerpt scope', () => {
  const source = {
    section: 'California Stats. 1996 ch. 862 §14 — Probate Code §3920.5',
    raw_sha256: '886003f01fbcfa287bad6835b75acd0957792043592691ec87ab2e01c4acdc27',
    text_sha256: '9084e1c8528f52d2ddbcb0d54eff973e21b3ca7f0a27971919830f296b6ca538',
  } as const;
  const pages = { first_page: 1283, last_page: 1284, publisher_pages: 1904 };
  it('binds original publisher, reviewed derivative, eligible family and physical pages', () => {
    expect(manifest.pilotCaliforniaExcerptMatches(source.section, source, 'kyc-k1', pages)).toBe(true);
    expect(manifest.pilotCaliforniaExcerptMatches(source.section, source, 'kyc-k2', pages)).toBe(false);
    expect(manifest.pilotCaliforniaExcerptMatches(source.section, { ...source, raw_sha256: 'f'.repeat(64) }, 'kyc-k1', pages)).toBe(false);
    expect(manifest.pilotCaliforniaExcerptMatches(source.section, { ...source, text_sha256: 'f'.repeat(64) }, 'kyc-k1', pages)).toBe(false);
    expect(manifest.pilotCaliforniaExcerptMatches(source.section, source, 'kyc-k1', { ...pages, first_page: 1282 })).toBe(false);
  });
  it('refuses a California product default without its governing-state predicate', () => {
    expect(manifest.a203CaliforniaConditionMatches({ fact: 'application__registration_type', op: 'eq', value: 'custodial' })).toBe(false);
    expect(manifest.a203CaliforniaConditionMatches(null)).toBe(false);
  });
});
