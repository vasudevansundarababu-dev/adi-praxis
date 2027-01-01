import type { TemplateProfile } from '@praxis/shared';
import type { Template } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { JOINT_TEMPLATE_SPEC } from '../src/anvil/joint-template';
import { allowedDifferences, carriedOutput, carriedWordsSha256, environmentFamily, formSignature, sameUseCaseProblems } from '../src/projects/template-move';

/**
 * D-131 (owner, 28 Nov 2026): "Move to the newer version" is offered only for the same use case: same lineage, published,
 * the same form fields (keys, types, required), the same rubric criteria and the same environment family. Database-free.
 */
const form = (
  id: string,
  o: {
    s4Help?: string;
    stepsType?: string;
    extraField?: boolean;
    required?: boolean;
  } = {},
) =>
  ({
    profileId: id,
    version: 1,
    storage: 'sections',
    sections: [
      {
        key: 'S1',
        title: 'Assignment',
        fields: [
          {
            key: 'title',
            type: 'text',
            label: 'Title',
            required: o.required ?? true,
          },
          ...(o.extraField ? [{ key: 'notes', type: 'text', label: 'Notes' }] : []),
        ],
      },
      {
        key: 'S4',
        title: 'Policies',
        ...(o.s4Help ? { help: o.s4Help } : {}),
        fields: [
          {
            key: 'statePolicies',
            type: 'list',
            label: 'Policies',
            itemFields: [{ key: 'ruleId', type: 'text', label: 'Rule', required: true }],
          },
        ],
      },
      {
        key: 'S5',
        title: 'Procedure',
        fields: [{ key: 'steps', type: o.stepsType ?? 'list', label: 'Steps' }],
      },
      {
        key: 'S7',
        title: 'Rubric',
        fields: [{ key: 'criteria', type: 'criterion', label: 'Criteria' }],
      },
    ],
  }) as unknown as TemplateProfile;

const evaluators = (ids: string[], version = '1') =>
  ids.map((id) => ({
    criterion_id: id,
    capability: { id: 'kyc-judgment-rubric-v1', version },
    evidence_source: 'output',
  }));
const template = (o: { version: number; lineage?: string; profileId?: string; status?: string; env?: string; toolCalls?: number; criteria?: string[]; evaluatorVersion?: string; studio?: number }) =>
  ({
    id: `t-${o.version}`,
    lineageId: o.lineage ?? 'lin-1',
    version: o.version,
    status: o.status ?? 'PUBLISHED',
    profileId: o.profileId ?? `form-v${o.version}`,
    workflowName: 'KYC Judgment v1',
    anvilSpec: {
      schemaVersion: JOINT_TEMPLATE_SPEC,
      execution: {
        environments: [{ environment_key: o.env ?? 'kyc-judgment-openenv@1' }],
        limits: { tool_calls: o.toolCalls ?? 150, wall_seconds: 900 },
        evaluators: evaluators(o.criteria ?? ['tool_calls', 'rules_applied'], o.evaluatorVersion),
      },
      requirement: { studio_version: o.studio ?? 3 },
    },
  }) as unknown as Template;

const v4 = template({ version: 4 });
const v6 = template({ version: 6, toolCalls: 100, studio: 4 });
const same = {
  a: form('form-v4'),
  b: form('form-v6', {
    s4Help: 'Not Applicable. Rules come from the policy library (C1).',
  }),
};

describe('same use case (D-131)', () => {
  it('v4 → v6 with only help text, the form id, a limit and Studio’s version changed is the same use case', () => {
    expect(sameUseCaseProblems(v4, v6, same)).toEqual([]);
    expect(allowedDifferences(v4, v6, same)).toEqual(['Form id: form-v4 → form-v6 (same fields)', 'Help text or labels changed: S4', 'Limit tool_calls: 150 → 100', 'Studio version: 3 → 4']);
  });

  it('the form signature covers keys, types and required, item fields included', () => {
    expect(formSignature(form('x'))).toEqual(['S1.title:text*', 'S4.statePolicies:list', 'S4.statePolicies[].ruleId:text*', 'S5.steps:list', 'S7.criteria:criterion']);
  });

  it('a field added, retyped or made optional is not the same use case (the tasks would need re-authoring)', () => {
    for (const b of [form('form-v6', { extraField: true }), form('form-v6', { stepsType: 'text' }), form('form-v6', { required: false })]) {
      const p = sameUseCaseProblems(v4, v6, { a: same.a, b });
      expect(p).toHaveLength(1);
      expect(p[0]).toMatch(/^The form’s fields differ \(.*\)\. Tasks would have to be re-authored\.$/);
    }
    expect(
      sameUseCaseProblems(v4, v6, {
        a: same.a,
        b: form('form-v6', { stepsType: 'text' }),
      })[0],
    ).toContain('only in v4: S5.steps:list; only in v6: S5.steps:text');
  });

  it('other rubric criteria, another evaluator version or another environment family is not the same use case', () => {
    expect(sameUseCaseProblems(v4, template({ version: 6, criteria: ['tool_calls'] }), same)).toEqual([
      'The rubric criteria differ (an id, its evaluator, weight or critical flag). Tasks would have to be re-reviewed.',
    ]);
    expect(sameUseCaseProblems(v4, template({ version: 6, evaluatorVersion: '2' }), same)).toEqual([
      'The rubric criteria differ (an id, its evaluator, weight or critical flag). Tasks would have to be re-reviewed.',
    ]);
    expect(sameUseCaseProblems(v4, template({ version: 6, env: 'kyc-onboarding-env@1' }), same)).toEqual([
      'The environment differs (kyc-judgment-openenv → kyc-onboarding-env): that is another use case.',
    ]);
    // A new version of the same environment is the same family.
    expect(environmentFamily(template({ version: 6, env: 'kyc-judgment-openenv@2' }))).toBe('kyc-judgment-openenv');
    expect(sameUseCaseProblems(v4, template({ version: 6, env: 'kyc-judgment-openenv@2' }), same)).toEqual([]);
  });

  it('another template, an unpublished version or a missing form is refused', () => {
    expect(sameUseCaseProblems(v4, template({ version: 6, lineage: 'lin-2' }), same)).toEqual(['The newer version belongs to another template.']);
    expect(sameUseCaseProblems(v4, template({ version: 6, status: 'DRAFT' }), same)).toEqual(['Version 6 is not published.']);
    expect(sameUseCaseProblems(v4, v6, { a: same.a, b: null })[0]).toBe('The form of version 6 is not available, so its fields can’t be compared.');
  });
});

describe('carried word for word (D-131)', () => {
  const approved = {
    header: { title: 'Review retail deposit account application' },
    profile: { id: 'form-v4', version: 1 },
    sections: {
      S1: { title: 'Review retail deposit account application' },
      S7: { criteria: [{ id: 'tool_calls', weight: 5 }] },
    },
    praxisContract: { compiled: true },
    praxisContractCompiled: { id: 'form-v4', version: 1, revisionId: 'x' },
  };
  it('the title and sections are the approved words; only the form reference names the newer form; compiled data is dropped', () => {
    const out = carriedOutput(approved, same.b);
    expect(out).toEqual({
      header: approved.header,
      profile: { id: 'form-v6', version: 1 },
      sections: approved.sections,
    });
    expect(carriedWordsSha256(out)).toBe(carriedWordsSha256(approved));
    expect(
      carriedWordsSha256({
        ...out,
        sections: { ...(out.sections as Record<string, unknown>), S1: { title: 'Changed' } },
      }),
    ).not.toBe(carriedWordsSha256(approved));
    // The approved output itself is never changed.
    expect(approved.profile.id).toBe('form-v4');
  });
});
