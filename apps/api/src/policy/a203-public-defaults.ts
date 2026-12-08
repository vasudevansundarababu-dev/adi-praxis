import { PolicyRuleBody, type ClauseCondition } from '@praxis/shared';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import { textSha256 } from './text-hash';

export const A203_CIP_CUSTOMER = '31 CFR 1020.100(b)(1)(ii)(A)';
export const A203_CIP_VERIFICATION = '31 CFR 1020.220(a)(2)(iii)';
export const A203_RISK_CDD = '31 CFR 1020.210(a)(2)(v), (b)(5)(v)';
export const A203_ACH = 'Schwab MoneyLink Terms §15 — Transfers To and From Third-Party Accounts';
export const A203_CA_CUTMA = 'California Stats. 1996 ch. 862 §14 — Probate Code §3920.5';
const LABEL = 'industry practice default, pending SME confirmation';

export const californiaPublisherPages = { first_page: 1283, last_page: 1284, publisher_pages: 1904 } as const;
const californiaCondition: ClauseCondition = { all: [
  { fact: 'application__governing_state', op: 'eq', value: 'US-CA' },
  { fact: 'application__registration_type', op: 'eq', value: 'custodial' },
  { fact: 'application__custodial_instrument_kind', op: 'eq', value: 'california_utma' },
  { fact: 'application__custodial_delay_term', op: 'eq', value: 'not_specified' },
] };

export function a203CaliforniaConditionMatches(condition: ClauseCondition | undefined): boolean {
  return condition != null && jcsSha256(condition) === jcsSha256(californiaCondition);
}

export const a203SourcePins = {
  [A203_CIP_CUSTOMER]: {
    url: 'https://www.govinfo.gov/content/pkg/CFR-2025-title31-vol3/pdf/CFR-2025-title31-vol3-sec1020-100.pdf',
    raw_sha256: '0f4cc165af82510e4ef453740a716b58d8eb76f1da5679ace8f7ce483b02e91f',
    text_sha256: '6960e70eb4bcade761d68c1c000d31af62c6ba6ef4932ff140b376ad84c37415',
    start_char: 4973,
    quote_sha256: '3495d7700032d4132b3013b668a20a3a5f5e7b63e7b65dae6754f288cfe1cd3a',
    families: ['kyc-k1'],
  },
  [A203_CIP_VERIFICATION]: {
    url: 'https://www.govinfo.gov/content/pkg/CFR-2025-title31-vol3/pdf/CFR-2025-title31-vol3-sec1020-220.pdf',
    raw_sha256: '322b9b24d042e6bfdcdce13775116baa43871f39ed039b889e60195b39c8ee97',
    text_sha256: '476cdcc8402ee975dccba48c4defa67be44e6f94c85e7ef729db37831ecf3974',
    start_char: 8756,
    quote_sha256: '82d6ea78a38081cb4040db5ccff8adc4db1ef93746ac4e8e4ca4452d98a72832',
    families: ['kyc-k2'],
  },
  [A203_RISK_CDD]: {
    url: 'https://www.govinfo.gov/content/pkg/CFR-2025-title31-vol3/pdf/CFR-2025-title31-vol3-sec1020-210.pdf',
    raw_sha256: '74d28057a74048688d67eb0bfa26118fccef5eac9ed32aae87ecdb45d4581339',
    text_sha256: '5533173c98edbc14e9fe1e7032973f9761780a52cf66f5afc86dafc9f7111781',
    start_char: 3076,
    quote_sha256: 'af0e39d0c3bca630da99d56f8878db5983bf5f3da1ccb7ca57bd6d4dd0a2d447',
    families: ['kyc-k1', 'kyc-k2'],
  },
  [A203_ACH]: {
    url: 'https://disclosures.schwab.com/SchwabDashboard/61370/REG10623.pdf',
    raw_sha256: '8159131627d3bc6e2ea0f0919f2525a3b52e4dd3cf73d1624af4b1dfa9b3f1c5',
    text_sha256: 'b85ec666fd9525ee4bed2681339e24376f35d5c99e169e3b94d8099099019f6b',
    start_char: 31444,
    quote_sha256: 'a1ef1b9b0a8b885e8b658bce09d269745c7d020580cc473e2d0b606a44dfaf46',
    families: ['kyc-k1'],
  },
  [A203_CA_CUTMA]: {
    url: 'https://clerk.assembly.ca.gov/sites/clerk.assembly.ca.gov/files/archive/Statutes/1996/vol%203.pdf',
    raw_sha256: '886003f01fbcfa287bad6835b75acd0957792043592691ec87ab2e01c4acdc27',
    text_sha256: '9084e1c8528f52d2ddbcb0d54eff973e21b3ca7f0a27971919830f296b6ca538',
    start_char: 2643,
    quote_sha256: 'abd1fd53130872679992aa6443ec0e80a7997a984d019eaa480b64062e082db5',
    families: ['kyc-k1'],
  },
} as const;

export const A203PublicAuthority = z.object({
  label: z.literal(LABEL),
  url: z.string().url(),
  section: z.enum([A203_CIP_CUSTOMER, A203_CIP_VERIFICATION, A203_RISK_CDD, A203_ACH, A203_CA_CUTMA]),
  retrieved_on: z.string().date(),
}).strict();

const A203Kind = z.enum(['K1-CIP-OPENER', 'K2-CIP-VERIFICATION-GAP', 'KYC-RISK-EVIDENCE', 'K1-ACH-FUNDING-AUTHORITY', 'K1-CALIFORNIA-UTMA-NO-DELAY']);

export const A203PublicDefault = A203PublicAuthority.extend({
  owner_gap_ref: A203Kind,
  clause_id: z.string().min(1).max(200),
  project_values: z.object({ revision: z.number().int().positive(), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
}).strict();
export type A203PublicDefault = z.infer<typeof A203PublicDefault>;

type DefaultDefinition = {
  section: keyof typeof a203SourcePins;
  title: string;
  requirement: string;
  action: string;
  condition: ClauseCondition;
  subject: 'party' | 'case';
  customerType: 'individual' | 'legal_entity' | null;
};

const definitions: Record<z.infer<typeof A203Kind>, DefaultDefinition> = {
  'K1-CIP-OPENER': {
    section: A203_CIP_CUSTOMER,
    title: 'CIP identity of account opener',
    requirement: "Identify the individual opening the account on behalf of a person who lacks legal capacity as the CIP customer for this branch. Verify the opener's identity and record the authority evidence.",
    action: 'verify_customer_identity',
    condition: { fact: 'application__opener_authority_kind', op: 'eq', value: 'acting_for_person_lacking_legal_capacity' },
    subject: 'party',
    customerType: 'individual',
  },
  'K2-CIP-VERIFICATION-GAP': {
    section: A203_CIP_VERIFICATION,
    title: 'Document an unresolved customer identity',
    requirement: 'When identity evidence is missing or conflicting, document the unresolved evidence and follow the applicable bank CIP procedures for use, restriction, closure or reporting. Keep the actual bank procedure and any verified due time in the case record.',
    action: 'request_information',
    condition: { fact: 'identity_evidence__record_status', op: 'eq', value: 'missing_or_conflicting' },
    subject: 'case',
    customerType: 'legal_entity',
  },
  'KYC-RISK-EVIDENCE': {
    section: A203_RISK_CDD,
    title: 'Document the objective inputs for risk-based customer due diligence',
    requirement: 'Assess the evidenced nature and purpose of the customer relationship. Document the relevant customer, product, ownership and expected-activity facts and the basis for further review. Apply the specific governed risk model or independent trigger where verified.',
    action: 'assess_risk_factors',
    condition: null,
    subject: 'case',
    customerType: null,
  },
  'K1-ACH-FUNDING-AUTHORITY': {
    section: A203_ACH,
    title: 'Verify authority for a permitted third-party ACH transfer',
    requirement: 'For an eligible ACH product that permits third-party funding, verify the funding account ownership and obtain documented authority from the third-party account holders before accepting the instruction. Preserve unresolved authority for the authorized review process.',
    action: 'verify_funding_authority',
    condition: { all: [
      { fact: 'funding__channel', op: 'eq', value: 'ach' },
      { fact: 'funding__account_owner_relationship', op: 'eq', value: 'third_party' },
      { fact: 'product__third_party_ach_permitted', op: 'eq', value: true },
    ] },
    subject: 'case',
    customerType: 'individual',
  },
  'K1-CALIFORNIA-UTMA-NO-DELAY': {
    section: A203_CA_CUTMA,
    title: 'California CUTMA transfer age when the instrument specifies no delayed age',
    requirement: 'When the transfer is governed by California CUTMA and the applicable instrument specifies no delayed transfer age, apply the statutory age of 18 for transfer to the beneficiary under this branch. Review any expressed delayed term with its separate transfer-specific scope.',
    action: 'verify_custodial_termination',
    condition: californiaCondition,
    subject: 'case',
    customerType: 'individual',
  },
};

export function isA203Default(value: unknown): value is A203PublicDefault {
  return A203PublicDefault.safeParse(value).success;
}

export function a203PublicDefaultMatches(family: string, rule: {
  rule_id: string;
  raw_sha256: string;
  text_sha256: string;
  locator: string;
  start_char: number;
  quote: string;
  public_default?: unknown;
  body: PolicyRuleBody;
}): boolean {
  if (!isA203Default(rule.public_default)) return false;
  const fallback = rule.public_default;
  const { section, title, requirement, action, condition, subject, customerType } = definitions[fallback.owner_gap_ref];
  const pin = a203SourcePins[section];
  const families: readonly string[] = pin.families;
  const expectedBody = PolicyRuleBody.parse({
    title: `${title} (${LABEL})`,
    requirement: `${requirement} (${LABEL})`,
    requirementType: 'obligation',
    applicability: { actors: ['agent'], actions: [action] },
    condition,
    effective: { from: '2026-12-08', conditionText: LABEL },
    library: { kind: section === A203_ACH ? 'policy' : 'regulation',
      issuer: section === A203_ACH ? 'bank' : section === A203_CA_CUTMA ? 'state' : 'federal',
      jurisdiction: section === A203_CA_CUTMA ? 'US-CA' : 'US', subject,
      scope: { process: 'account_opening', ...(customerType ? { customer_types: [customerType] } : {}) },
      effect: 'obligation', effectiveMode: 'from_date' },
  });
  return rule.rule_id === fallback.owner_gap_ref && fallback.section === section && fallback.url === pin.url &&
    families.includes(family) && rule.raw_sha256 === pin.raw_sha256 && rule.text_sha256 === pin.text_sha256 &&
    rule.locator === section && rule.start_char === pin.start_char && textSha256(rule.quote) === pin.quote_sha256 &&
    (section !== A203_CA_CUTMA || a203CaliforniaConditionMatches(rule.body.condition)) &&
    jcsSha256(rule.body) === jcsSha256(expectedBody);
}
