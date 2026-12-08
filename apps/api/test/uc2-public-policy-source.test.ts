import { describe, expect, it } from 'vitest';
import { pilotGrantConfig } from '../src/auth/delegated-pilot';
import { ProjectValueImport } from '../src/benchmark-v3/project-values';
import { PilotPolicyPublication, SAR_FILING_DEFAULT_TEXT, sarSourcePins } from '../src/policy/pilot-publication-manifest';

const CFR = {
  source_class: 'public_a141',
  file_name: 'uc2-bank-sar.pdf',
  format: 'pdf',
  title: 'Reports by banks of suspicious transactions',
  jurisdiction: 'US',
  raw_sha256: 'eb81d482cda2e4755540d48c128df37d5dc33f93444e0ddf405bedd2fc340287',
  text_sha256: '4f96912e90006b26567a72e7c9897579e5e895a5e081d69d3e36615854613550',
  public_authority: {
    label: 'industry practice default, pending SME confirmation',
    url: 'https://www.govinfo.gov/content/pkg/CFR-2025-title31-vol3/pdf/CFR-2025-title31-vol3-sec1020-320.pdf',
    section: '31 CFR 1020.320(a)(1)-(2)',
    retrieved_on: '2026-12-08',
  },
};
const NARRATIVE = {
  ...CFR,
  file_name: 'fincen-narrative.pdf',
  title: 'Suggestions for Addressing Common Errors Noted in Suspicious Activity Reporting',
  raw_sha256: '305e2710b30e405d966497b516f7b14c03dc7587ff446fe954642acba2dad607',
  text_sha256: '911c1a2c8e9712252826cdb28f39819793bafe45ae7bfea3beba4809e9ebbbc7',
  public_authority: {
    ...CFR.public_authority,
    section: 'FinCEN SAR Common Errors section 1',
    url: 'https://www.fincen.gov/system/files/shared/SAR_Common_Errors_Web_Posting.pdf',
  },
};

const grant = (sources: unknown[], family = 'aml-uc2') => pilotGrantConfig(JSON.stringify({
  actor_id: '6f932cc4-0601-4520-aa3b-ed17b375e301',
  owner_id: '6f932cc4-0601-4520-aa3b-ed17b375e302',
  tenant_id: '6f932cc4-0601-4520-aa3b-ed17b375e303',
  grant_id: 'A-116',
  operations: ['POST /projects/:projectId/policy/pilot-source-intakes'],
  targets: [{
    project_id: '6f932cc4-0601-4520-aa3b-ed17b375e304',
    family,
    bundle_sha256: '1'.repeat(64),
    stage: 'review_only',
    sme_user_ids: ['6f932cc4-0601-4520-aa3b-ed17b375e305'],
    policy_source_intakes: sources,
  }],
}));

describe('REQ-I5 REQ-R2 A161 UC2 public policy sources', () => {
  it('accepts exact federal legal criteria and separate narrative guidance only for the UC2 review scope', () => {
    expect(grant([CFR, NARRATIVE])?.targets[0]?.policy_source_intakes).toEqual([CFR, NARRATIVE]);
    expect(grant([CFR, NARRATIVE], 'aml-uc1')).toBeNull();
    expect(grant([CFR, NARRATIVE], 'aml-uc3')).toBeNull();
  });

  it('refuses changes to source provenance, raw and normalized bytes, or the explicit SME confirmation label', () => {
    expect(grant([{ ...CFR, raw_sha256: 'f'.repeat(64) }])).toBeNull();
    expect(grant([{ ...NARRATIVE, text_sha256: 'f'.repeat(64) }])).toBeNull();
    expect(grant([{ ...CFR, public_authority: { ...CFR.public_authority, label: 'approved bank policy' } }])).toBeNull();
    expect(grant([{ ...NARRATIVE, public_authority: CFR.public_authority }])).toBeNull();
  });
});

describe('REQ-I5 REQ-R2 A161 UC2 rule manifest', () => {
  it('retains the governing CFR and separately pinned FinCEN citation with exact project Values scope', () => {
    const primary = CFR.public_authority;
    const secondary = NARRATIVE.public_authority;
    const manifest = {
      schema_version: 'adi.forge.pilot-source-policy.v1',
      family: 'aml-uc2',
      project_id: '6f932cc4-0601-4520-aa3b-ed17b375e304',
      bundle_sha256: '1'.repeat(64),
      requirements_sha256: '2'.repeat(64),
      clauses: { 'PIL-FR-01': 'PIL-FR-01' },
      blocking_gaps: [],
      rules: [{
        rule_id: 'PIL-FR-01',
        document_version_id: '6f932cc4-0601-4520-aa3b-ed17b375e306',
        raw_sha256: CFR.raw_sha256,
        text_sha256: CFR.text_sha256,
        locator: primary.section,
        start_char: 2498,
        quote: 'Synthetic span shape tested separately against pinned official bytes.',
        body: { title: 'Filing review', requirement: 'UC2 review scope' },
        public_default: {
          ...primary,
          owner_gap_ref: 'PIL-FR-01',
          clause_id: 'PIL-FR-01',
          project_values: { revision: 1, sha256: '3'.repeat(64) },
          narrative_source: {
            ...secondary,
            document_version_id: '6f932cc4-0601-4520-aa3b-ed17b375e307',
            raw_sha256: NARRATIVE.raw_sha256,
            text_sha256: NARRATIVE.text_sha256,
            start_char: 2888,
            quote: 'Synthetic narrative span shape.',
          },
        },
      }],
    };
    expect(PilotPolicyPublication.safeParse(manifest).success).toBe(true);
    const rule = manifest.rules[0]!;
    const withoutGuidance = { ...rule.public_default, narrative_source: undefined };
    expect(PilotPolicyPublication.safeParse({ ...manifest, rules: [{ ...rule, public_default: withoutGuidance }] }).success).toBe(false);
  });

  it('gives the actor the complete source-bounded filing criteria without granting approval or closure', () => {
    const passage = sarSourcePins['31 CFR 1020.320(a)(1)-(2)'].passage;
    expect(passage.start_char).toBeLessThan(2498);
    expect(passage.end_char).toBeGreaterThan(2621);
    expect(SAR_FILING_DEFAULT_TEXT).toContain('illegal proceeds');
    expect(SAR_FILING_DEFAULT_TEXT).toContain('evade applicable Bank Secrecy Act requirements');
    expect(SAR_FILING_DEFAULT_TEXT).toContain('no reasonable explanation');
    expect(SAR_FILING_DEFAULT_TEXT).toContain('does not decide voluntary filing or closure');
  });
});

describe('REQ-I5 A164 typed pilot project Values', () => {
  const pilot_scope = { label: 'pilot values', institution_kind: 'bank', jurisdiction: 'US' };
  it('accepts the exact typed scope and refuses incorrect or unlabelled variants', () => {
    expect(ProjectValueImport.parse({ values: { pilot_scope } }).values.pilot_scope).toEqual(pilot_scope);
    for (const scope of [
      { ...pilot_scope, label: 'approved SME decision' },
      { ...pilot_scope, institution_kind: true },
      { ...pilot_scope, jurisdiction: 'GB' },
      { ...pilot_scope, case_fact_id: 'fixture' },
    ]) {
      expect(ProjectValueImport.safeParse({ values: { pilot_scope: scope } }).success).toBe(false);
    }
  });
});

describe('REQ-I5 A165 native source receipt selectors', () => {
  const source = {
    rule_id: 'SOURCE-RULE',
    raw_sha256: 'a'.repeat(64),
    text_sha256: 'b'.repeat(64),
    locator: 'line 1',
    start_char: 0,
    quote: 'An exact cited source sentence for test.',
    body: { title: 'Test source rule', requirement: 'An exact cited source sentence for test.' },
  };
  const publish = (rule: object, family = 'aml-uc1') => PilotPolicyPublication.safeParse({
    schema_version: 'adi.forge.pilot-source-policy.v1',
    family,
    project_id: '6f932cc4-0601-4520-aa3b-ed17b375e304',
    bundle_sha256: '1'.repeat(64),
    requirements_sha256: '2'.repeat(64),
    clauses: { 'source-clause': source.rule_id },
    blocking_gaps: [],
    rules: [{ ...source, ...rule }],
  });
  it('accepts native intake SHA or an explicit native UUID and refuses ambiguous and missing selectors', () => {
    const id = '6f932cc4-0601-4520-aa3b-ed17b375e306';
    const sha = 'c'.repeat(64);
    expect(publish({ source_intake_sha256: sha }).success).toBe(true);
    expect(publish({ document_version_id: id }).success).toBe(true);
    expect(publish({ source_intake_sha256: sha, document_version_id: id }).success).toBe(false);
    expect(publish({}).success).toBe(false);
  });
  it('accepts a workbook receipt only under the exact K1 source family', () => {
    const workbook_source_sha256 = 'd3679ecb439d43a4dc3b885b0c202e63dd2fc13bf0b2de3b78997fbd4efe7188';
    expect(publish({ workbook_source_sha256 }, 'kyc-k1').success).toBe(true);
    expect(publish({ workbook_source_sha256 }, 'aml-uc1').success).toBe(false);
  });
});
