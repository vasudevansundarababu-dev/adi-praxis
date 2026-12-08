import { FACT_ID, PolicyRuleBody } from '@praxis/shared';
import { z } from 'zod';
import { K1_PILOT_WORKBOOK } from './k1-pilot-workbook';
import { A203_ACH, A203_CA_CUTMA, A203_CIP_CUSTOMER, A203_CIP_VERIFICATION, A203_RISK_CDD, A203PublicAuthority, A203PublicDefault,
  a203PublicDefaultMatches, a203SourcePins, californiaPublisherPages, isA203Default } from './a203-public-defaults';
export { a203CaliforniaConditionMatches, a203PublicDefaultMatches } from './a203-public-defaults';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Key = z.string().min(1).max(200);
const NativeDocumentPin = {
  document_version_id: z.string().uuid().optional(),
  source_intake_sha256: Hash.optional(),
};
export const INDUSTRY_DEFAULT_LABEL = 'industry practice default, pending SME confirmation';
export const SIGNATURE_DEFAULT_TEXT = 'When an applicable agreement requires a signature, inspect the authorized retained record for the signature and its recorded signing date or timestamp if available. Keep missing evidence unresolved. Do not reject a valid signature solely because it is electronic.';
export const SAR_FILING_DEFAULT_TEXT = [
  'For an applicable U.S. bank transaction, assess mandatory reporting under 31 CFR 1020.320(a)(2).',
  'Verify the transaction was conducted or attempted by, at or through the bank and involved or aggregated at least $5,000 in funds or other assets.',
  'Record whether the bank knows, suspects or has reason to suspect illegal proceeds or their concealment, a design to evade applicable Bank Secrecy Act requirements, or apparent lack of purpose or customer atypicality.',
  'For the third basis, establish both that the transaction lacks a business or apparent lawful purpose or is atypical for the customer, and that the bank knows of no reasonable explanation after reviewing the available facts.',
  'Document the applicable basis and supporting facts. Preserve unresolved scope or evidence under INV-01.',
  'Keep the internal recommendation, independent sign-off, handoff acceptance and filing separate.',
  'Use FinCEN narrative guidance to explain the parties, activity, timing, location, reasons and method.',
  'The mandatory test alone does not decide voluntary filing or closure.',
].join(' ');
const PublicClockAuthority = z.object({
  label: z.literal(INDUSTRY_DEFAULT_LABEL),
  url: z.literal('https://www.govinfo.gov/content/pkg/CFR-2025-title31-vol3/pdf/CFR-2025-title31-vol3-sec1020-320.pdf'),
  section: z.literal('31 CFR 1020.320(b)(3)'),
  retrieved_on: z.string().date(),
}).strict();
const PublicSignatureAuthority = z.object({
  label: z.literal(INDUSTRY_DEFAULT_LABEL),
  url: z.literal('https://www.govinfo.gov/content/pkg/USCODE-2024-title15/pdf/USCODE-2024-title15-chap96-subchapI-sec7001.pdf'),
  section: z.literal('15 USC 7001(a), (b), (d)(1)'),
  retrieved_on: z.string().date(),
}).strict();
const PublicSarFilingAuthority = z.object({
  label: z.literal(INDUSTRY_DEFAULT_LABEL),
  url: z.literal('https://www.govinfo.gov/content/pkg/CFR-2025-title31-vol3/pdf/CFR-2025-title31-vol3-sec1020-320.pdf'),
  section: z.literal('31 CFR 1020.320(a)(1)-(2)'),
  retrieved_on: z.string().date(),
}).strict();
const PublicSarNarrativeAuthority = z.object({
  label: z.literal(INDUSTRY_DEFAULT_LABEL),
  url: z.literal('https://www.fincen.gov/system/files/shared/SAR_Common_Errors_Web_Posting.pdf'),
  section: z.literal('FinCEN SAR Common Errors section 1'),
  retrieved_on: z.string().date(),
}).strict();
export const PERIODIC_REVIEW_SECTION = 'FFIEC BSA/AML Manual — Customer Due Diligence, Ongoing Monitoring';
export const PERIODIC_REVIEW_URL = 'https://bsaaml.ffiec.gov/manual/AssessingComplianceWithBSARegulatoryRequirements/02';
const BENEFICIAL_OWNERSHIP_SECTION = '31 CFR 1010.230(b), (d), (e), (h)';
const CORRESPONDENT_SECTION = '31 CFR 1010.610(a)-(d)';
const FFIEC_OWNERSHIP_SECTION = 'FFIEC BSA/AML Manual — Beneficial Ownership Requirements for Legal Entity Customers';
const FFIEC_CORRESPONDENT_SECTION = 'FFIEC BSA/AML Manual — Due Diligence Programs for Correspondent Accounts for Foreign Financial Institutions';

function publicAuthority<Section extends string, Url extends string>(section: Section, url: Url) {
  return z.object({
    label: z.literal(INDUSTRY_DEFAULT_LABEL),
    url: z.literal(url),
    section: z.literal(section),
    retrieved_on: z.string().date(),
  }).strict();
}

const PublicSourceAuthority = z.union([
  PublicClockAuthority, PublicSignatureAuthority, PublicSarFilingAuthority, PublicSarNarrativeAuthority,
  A203PublicAuthority,
  publicAuthority(BENEFICIAL_OWNERSHIP_SECTION, 'https://www.govinfo.gov/content/pkg/CFR-2025-title31-vol3/pdf/CFR-2025-title31-vol3-sec1010-230.pdf'),
  publicAuthority(CORRESPONDENT_SECTION, 'https://www.govinfo.gov/content/pkg/CFR-2025-title31-vol3/pdf/CFR-2025-title31-vol3-sec1010-610.pdf'),
  publicAuthority(PERIODIC_REVIEW_SECTION, PERIODIC_REVIEW_URL),
  publicAuthority(FFIEC_OWNERSHIP_SECTION, 'https://bsaaml.ffiec.gov/manual/AssessingComplianceWithBSARegulatoryRequirements/03'),
  publicAuthority(FFIEC_CORRESPONDENT_SECTION, 'https://bsaaml.ffiec.gov/manual/AssessingComplianceWithBSARegulatoryRequirements/10'),
]);
const publicSourceFamilies: Record<z.infer<typeof PublicSourceAuthority>['section'], readonly string[]> = {
  '31 CFR 1020.320(b)(3)': ['aml-uc3'],
  '15 USC 7001(a), (b), (d)(1)': ['kyc-k1'],
  '31 CFR 1020.320(a)(1)-(2)': ['aml-uc2'],
  'FinCEN SAR Common Errors section 1': ['aml-uc2'],
  [BENEFICIAL_OWNERSHIP_SECTION]: ['kyc-k2', 'kyc-k4'],
  [CORRESPONDENT_SECTION]: ['kyc-k4'],
  [PERIODIC_REVIEW_SECTION]: ['kyc-k2', 'kyc-k3', 'kyc-k4'],
  [A203_CIP_CUSTOMER]: a203SourcePins[A203_CIP_CUSTOMER].families,
  [A203_CIP_VERIFICATION]: a203SourcePins[A203_CIP_VERIFICATION].families,
  [A203_RISK_CDD]: a203SourcePins[A203_RISK_CDD].families,
  [A203_ACH]: a203SourcePins[A203_ACH].families,
  [A203_CA_CUTMA]: a203SourcePins[A203_CA_CUTMA].families,
  [FFIEC_OWNERSHIP_SECTION]: ['kyc-k2', 'kyc-k4'],
  [FFIEC_CORRESPONDENT_SECTION]: ['kyc-k4'],
};
export const sarSourcePins = {
  '31 CFR 1020.320(a)(1)-(2)': {
    raw_sha256: 'eb81d482cda2e4755540d48c128df37d5dc33f93444e0ddf405bedd2fc340287',
    text_sha256: '4f96912e90006b26567a72e7c9897579e5e895a5e081d69d3e36615854613550',
    start_char: 2498,
    quote_sha256: 'c627aa0e6583daf83a7da0e5e7cbf5f6dafd4845cc1f7917d7550b77d5543198',
    passage: { start_char: 1947, end_char: 3683, sha256: '6f4d49c1a75b9821a6820c0dc3efc5aa7491a67416f0e9f278469432f86f35a5' },
  },
  'FinCEN SAR Common Errors section 1': {
    raw_sha256: '305e2710b30e405d966497b516f7b14c03dc7587ff446fe954642acba2dad607',
    text_sha256: '911c1a2c8e9712252826cdb28f39819793bafe45ae7bfea3beba4809e9ebbbc7',
    start_char: 2888,
    quote_sha256: 'ede410a4cf2735901db8d063d2a6b870056431d54f61373c0f6847d88d3ee56d',
  },
} as const;
const pinnedPublicAuthorityBytes: Record<string, { raw_sha256: string; text_sha256: string }> = {
  ...sarSourcePins,
  ...a203SourcePins,
  [BENEFICIAL_OWNERSHIP_SECTION]: {
    raw_sha256: 'b31ec07417fe2cea7a67c4786e41f799e1e4bd96d1cfbb522cac77ecf67ce58f',
    text_sha256: '7265b81d7c43ac2fefa5e6108d0fe3da0899a80d1fa41707cb706c5c2dbbf0b9',
  },
  [CORRESPONDENT_SECTION]: {
    raw_sha256: '427ab9af410aa4d38a881f8211ddc0c653a3fbdaa714c4903585177b0f11217a',
    text_sha256: '2174e757d8704ae1e49a6f231aa118f9e8afb5c3d512ebb3ea02985ace0d469d',
  },
};
const PublicDefault = z.union([
  A203PublicDefault,
  PublicClockAuthority.extend({ owner_gap_ref: z.literal('RPT-TIME-US'), clause_id: Key, covered_report_fact_id: z.string().regex(FACT_ID) }).strict(),
  PublicSignatureAuthority.extend({ owner_gap_ref: z.literal('K1-APPLICATION-SIGNATURE-DATE'), clause_id: Key, requires_signature_fact_id: z.string().regex(FACT_ID) }).strict(),
  PublicSarFilingAuthority.extend({
    owner_gap_ref: z.literal('PIL-FR-01'),
    clause_id: z.literal('PIL-FR-01'),
    project_values: z.object({ revision: z.number().int().positive(), sha256: Hash }).strict(),
    narrative_source: PublicSarNarrativeAuthority.extend({
      ...NativeDocumentPin,
      raw_sha256: z.literal(sarSourcePins['FinCEN SAR Common Errors section 1'].raw_sha256),
      text_sha256: z.literal(sarSourcePins['FinCEN SAR Common Errors section 1'].text_sha256),
      start_char: z.literal(sarSourcePins['FinCEN SAR Common Errors section 1'].start_char),
      quote: z.string().min(1).max(4000),
    }).strict().refine((source) => !!source.document_version_id !== !!source.source_intake_sha256),
  }).strict(),
]);
export const PilotPolicyBase = z.object({
  source_project_id: z.string().uuid(),
  revision: z.number().int().positive(),
  export_sha256: Hash,
}).strict();

export const PilotPolicyPublication = z.object({
  schema_version: z.literal('adi.forge.pilot-source-policy.v1'),
  family: Key,
  project_id: z.string().uuid(),
  bundle_sha256: Hash,
  requirements_sha256: Hash,
  clauses: z.record(Key, Key),
  blocking_gaps: z.array(Key).max(200),
  base: PilotPolicyBase.optional(),
  rules: z.array(z.object({
    rule_id: z.string().min(1).max(80),
    ...NativeDocumentPin,
    raw_sha256: Hash,
    text_sha256: Hash,
    locator: Key,
    start_char: z.number().int().nonnegative(),
    quote: z.string().min(1).max(4000),
    public_default: PublicDefault.optional(),
    workbook_source_sha256: z.literal(K1_PILOT_WORKBOOK.raw_sha256).optional(),
    body: PolicyRuleBody.strict(),
  }).strict().refine((rule) => rule.source_intake_sha256
    ? !rule.document_version_id && !rule.workbook_source_sha256
    : !!rule.document_version_id || !!rule.workbook_source_sha256)).min(1).max(100),
}).strict().refine((manifest) =>
  new Set(manifest.rules.map((rule) => rule.rule_id)).size === manifest.rules.length &&
  (manifest.family === 'kyc-k1' || manifest.rules.every((rule) => !rule.workbook_source_sha256)) &&
  manifest.rules.every((rule) => !isA203Default(rule.public_default) || a203PublicDefaultMatches(manifest.family, rule)));

export type PilotPolicyPublication = z.infer<typeof PilotPolicyPublication>;
export const PilotPolicyPublicationRef = z.object({ manifest_sha256: Hash }).strict();

export const PilotPolicySourceIntake = z.object({
  source_class: z.enum(['owner_aml_v4', 'owner_kyc_sop_v2', 'owner_a121_sop', 'public_a141']),
  file_name: z.string().min(1).max(180).regex(/^[^/\\\u0000]+\.(docx|pdf|txt|md)$/i),
  format: z.enum(['docx', 'pdf', 'txt', 'md']),
  title: z.string().min(1).max(300),
  jurisdiction: z.string().regex(/^[A-Z]{2}(?:-[A-Z0-9]{1,3})?$/),
  effective_from: z.string().date().optional(),
  raw_sha256: Hash,
  text_sha256: Hash,
  public_authority: PublicSourceAuthority.optional(),
}).strict().refine((source) => {
  if (source.source_class !== 'public_a141') return !source.public_authority;
  if (!source.public_authority || source.jurisdiction !== (source.public_authority.section === A203_CA_CUTMA ? 'US-CA' : 'US')) return false;
  const section = A203PublicAuthority.safeParse(source.public_authority);
  if (section.success && section.data.url !== a203SourcePins[section.data.section].url) return false;
  const pins = pinnedPublicAuthorityBytes[source.public_authority.section];
  return !pins || (source.format === 'pdf' && source.raw_sha256 === pins.raw_sha256 && source.text_sha256 === pins.text_sha256);
});

export type PilotPublicAuthority = NonNullable<z.infer<typeof PilotPolicySourceIntake>['public_authority']>;

export function pilotPublicSourceAllowsFamily(section: PilotPublicAuthority['section'], family: string) {
  return publicSourceFamilies[section].includes(family);
}

export function pilotSourcePageLimit(section: PilotPublicAuthority['section'] | undefined, source: { raw_sha256: string; text_sha256: string }, family: string, defaultPages: number) {
  const ach = a203SourcePins[A203_ACH];
  if (section === A203_ACH && family === 'kyc-k1' && source.raw_sha256 === ach.raw_sha256 && source.text_sha256 === ach.text_sha256) {
    return Math.max(defaultPages, 24);
  }
  return defaultPages;
}

export const CaliforniaPilotExcerpt = z.object({
  first_page: z.number().int().positive(), last_page: z.number().int().positive(), publisher_pages: z.number().int().positive(),
  text_base64: z.string().max(6000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict();

export function pilotCaliforniaExcerptMatches(section: PilotPublicAuthority['section'] | undefined, source: { raw_sha256: string; text_sha256: string }, family: string, pages: { first_page: number; last_page: number; publisher_pages: number }) {
  const ca = a203SourcePins[A203_CA_CUTMA];
  return section === A203_CA_CUTMA && family === 'kyc-k1' && source.raw_sha256 === ca.raw_sha256 &&
    source.text_sha256 === ca.text_sha256 && pages.first_page === californiaPublisherPages.first_page &&
    pages.last_page === californiaPublisherPages.last_page && pages.publisher_pages === californiaPublisherPages.publisher_pages;
}
