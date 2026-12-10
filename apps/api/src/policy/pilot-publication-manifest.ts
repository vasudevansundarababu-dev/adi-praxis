import { FACT_ID, PolicyRuleBody } from '@praxis/shared';
import { z } from 'zod';
import { K1_PILOT_WORKBOOK } from './k1-pilot-workbook';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Key = z.string().min(1).max(200);
export const INDUSTRY_DEFAULT_LABEL = 'industry practice default, pending SME confirmation';
export const SIGNATURE_DEFAULT_TEXT = 'When an applicable agreement requires a signature, inspect the authorized retained record for the signature and its recorded signing date or timestamp if available. Keep missing evidence unresolved. Do not reject a valid signature solely because it is electronic.';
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
const PublicDefault = z.union([
  PublicClockAuthority.extend({ owner_gap_ref: z.literal('RPT-TIME-US'), clause_id: Key, covered_report_fact_id: z.string().regex(FACT_ID) }).strict(),
  PublicSignatureAuthority.extend({ owner_gap_ref: z.literal('K1-APPLICATION-SIGNATURE-DATE'), clause_id: Key, requires_signature_fact_id: z.string().regex(FACT_ID) }).strict(),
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
    document_version_id: z.string().uuid(),
    raw_sha256: Hash,
    text_sha256: Hash,
    locator: Key,
    start_char: z.number().int().nonnegative(),
    quote: z.string().min(1).max(4000),
    public_default: PublicDefault.optional(),
    workbook_source_sha256: z.literal(K1_PILOT_WORKBOOK.raw_sha256).optional(),
    body: PolicyRuleBody.strict(),
  }).strict()).min(1).max(100),
}).strict().refine((manifest) => new Set(manifest.rules.map((rule) => rule.rule_id)).size === manifest.rules.length);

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
  public_authority: z.union([PublicClockAuthority, PublicSignatureAuthority]).optional(),
}).strict().refine((source) => source.source_class === 'public_a141' ? source.jurisdiction === 'US' && !!source.public_authority : !source.public_authority);
