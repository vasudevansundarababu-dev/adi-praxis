import { describe, expect, it } from 'vitest';
import { assembleApprovedTaskExport, APPROVED_TASK_EXPORT_SCHEMA } from '../src/anvil/approved-task-export';
import { jcsSha256 } from '../src/anvil/jcs';

/**
 * Owner, 27 Nov 2026: Studio's run coordinator reads each approved task revision as approved-task-export.v1 (bare, no
 * envelope). Required fields, the RL Gym project id, and package_sha256 = the RFC 8785 hash of the package without it.
 */
const sha = (c: string) => c.repeat(64);
const inputs = {
  projectId: '605fed3e-57d5-46b4-914f-0ba58d8cf91f',
  recordId: 'd451ebec-a228-442b-9c52-69e02d5b63e8',
  task: { taskId: 'e93ba324-4271-47fe-992b-f21d4ae6bdf5', revision: 1, packageSha256: sha('a') },
  template: { lineageId: '9b4579d2-3d38-44ed-8cdb-495b03b76870', version: 4, sha256: sha('b'), profileId: 'kyc-judgment-v1', profileVersion: 1, environmentAliases: ['kyc'], evaluators: [{ criterion_id: 'tool_calls' }] },
  caseSelector: { application_type: 'teen_joint' },
  snapshots: [{ id: '42b3a7bc-eb9f-4ab3-b9a9-26c88b017540', version: 1, contentSha256: sha('c') }],
  pkg: { schema: 'praxis.authored-task-package.v1', actor: { brief: 'Open a teen joint account' }, private: { reference: { decision: 'request_information' } } },
  clauses: [],
};

describe('approved-task-export.v1', () => {
  const out = assembleApprovedTaskExport(inputs);
  it('has every required field, in the contract’s shape', () => {
    for (const k of ['schema_version', 'export_format', 'project_id', 'task', 'template', 'case_selector', 'policy_snapshot_refs', 'actor_payload', 'private_payload_ref', 'package_sha256']) expect(out, k).toHaveProperty(k);
    expect(out.schema_version).toBe(APPROVED_TASK_EXPORT_SCHEMA);
    expect(out.project_id).toBe('prj_605fed3e57d546b4914f0ba58d8cf91f');
    expect(out.task).toEqual({ task_id: inputs.task.taskId, revision: 1, sha256: sha('a') });
    expect(out.template).toEqual({ praxis_lineage_id: inputs.template.lineageId, version: 4, sha256: sha('b'), profile_id: 'kyc-judgment-v1', profile_version: 1 });
    expect(out.policy_snapshot_refs).toEqual([{ id: inputs.snapshots[0]!.id, version: '1', content_sha256: sha('c') }]);
    expect(out).not.toHaveProperty('policy_clauses');
  });
  it('never carries the private part: only its reference and hash', () => {
    expect(JSON.stringify(out)).not.toContain('request_information');
    expect(out.private_payload_ref).toEqual({ artifact_ref: `forge://packages/${sha('a')}#private`, sha256: jcsSha256(inputs.pkg.private) });
  });
  it('package_sha256 is the RFC 8785 hash of the package without it', () => {
    const { package_sha256, ...rest } = out;
    expect(package_sha256).toBe(jcsSha256(rest));
  });
});
