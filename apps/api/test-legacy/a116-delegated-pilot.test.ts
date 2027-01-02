import { describe, expect, it } from 'vitest';
import { serializerCompiler } from 'fastify-type-provider-zod';
import {
  delegatedPilotGrant,
  delegatedPilotTarget,
  isDelegatedPilotAccount,
  pilotGrantConfig,
} from '../src/auth/delegated-pilot';

const actorId = '10000000-0000-4000-8000-000000000001';
const ownerId = '10000000-0000-4000-8000-000000000002';
const tenantId = '10000000-0000-4000-8000-000000000003';
const projectId = '10000000-0000-4000-8000-000000000004';
const bundleSha256 = 'a'.repeat(64);
const policy = {
  actor_id: actorId, owner_id: ownerId, tenant_id: tenantId, grant_id: 'A-116',
  operations: ['POST /projects/:id/automation-task-drafts'],
  targets: [{ project_id: projectId, family: 'aml-uc1', bundle_sha256: bundleSha256 }],
};
const actor = {
  type: 'USER' as const, userId: actorId, clientId: tenantId, roles: ['ADMIN' as const], sessionId: 'fixture',
  mustChangePassword: false, name: 'Automation (delegated by Vasudevan, 2026-12-08 02:14 UTC, pilot)',
};
const owner = { id: ownerId, clientId: tenantId, roles: ['ADMIN'], status: 'ACTIVE' };
const now = new Date('2026-12-08T03:30:00.000Z');

describe('A-116 REQ-I5 delegated pilot grant', () => {
  it('uses the trusted, local named account and an active distinct owner in the same tenant', () => {
    const config = pilotGrantConfig(JSON.stringify(policy));
    expect(isDelegatedPilotAccount(actor, config)).toBe(true);
    expect(isDelegatedPilotAccount(actor, null)).toBe(true);
    expect(isDelegatedPilotAccount({ ...actor, name: 'Renamed account' }, config)).toBe(true);
    expect(isDelegatedPilotAccount({ ...actor, userId: ownerId, name: 'Vasudevan' }, config)).toBe(false);
    expect(() => delegatedPilotGrant({ config, enabled: false, local: true, ip: '127.0.0.1', actor, owner, now })).toThrow();
    expect(() => delegatedPilotGrant({ config, enabled: true, local: false, ip: '127.0.0.1', actor, owner, now })).toThrow();
    expect(() => delegatedPilotGrant({ config, enabled: true, local: true, ip: '198.51.100.1', actor, owner, now })).toThrow();
    expect(() => delegatedPilotGrant({ config, enabled: true, local: true, ip: '127.0.0.1', actor: { ...actor, userId: ownerId }, owner, now })).toThrow();
    expect(() => delegatedPilotGrant({ config, enabled: true, local: true, ip: '127.0.0.1', actor, owner: { ...owner, status: 'DISABLED' }, now })).toThrow();
    expect(() => delegatedPilotGrant({ config, enabled: true, local: true, ip: '127.0.0.1', actor, owner: { ...owner, roles: ['PM'] }, now })).toThrow();
    expect(() => delegatedPilotGrant({ config, enabled: true, local: true, ip: '127.0.0.1', actor, owner, now: new Date('2027-01-01T00:00:00.000Z') })).toThrow();
    expect(delegatedPilotGrant({ config, enabled: true, local: true, ip: '::1', actor, owner, now })).toMatchObject({
      actor_kind: 'delegated_automation', delegated_by: ownerId, grant_id: 'A-116',
    });
  });

  it('A-120 REQ-I5 parses only exact reviewed provisioning operations and reserved project identities', () => {
    const target = { ...policy.targets[0], stage: 'review_only', sme_user_ids: [ownerId] };
    const grant = { ...policy, operations: ['POST /projects', 'POST /projects/:projectId/setup/imports'], targets: [target] };
    expect(pilotGrantConfig(JSON.stringify(grant))).toMatchObject(grant);
    expect(pilotGrantConfig(JSON.stringify({ ...grant, operations: [...grant.operations, 'POST /paid'] }))).toBeNull();
    expect(pilotGrantConfig(JSON.stringify({ ...grant, targets: [{ ...target, sme_user_ids: [] }] }))).toBeNull();
  });

  it('permits an exact configured family, project and compiled bundle only', () => {
    const config = pilotGrantConfig(JSON.stringify(policy));
    const target = { projectId, family: 'aml-uc1', bundleSha256 };
    expect(delegatedPilotTarget(config, target)).toBe(true);
    expect(delegatedPilotTarget(config, { ...target, family: 'aml-uc2' })).toBe(false);
    expect(delegatedPilotTarget(config, { ...target, projectId: ownerId })).toBe(false);
    expect(delegatedPilotTarget(config, { ...target, bundleSha256: 'b'.repeat(64) })).toBe(false);
    expect(pilotGrantConfig(JSON.stringify({ ...policy, owner_id: actorId }))).toBeNull();
    expect(pilotGrantConfig(JSON.stringify({ ...policy, targets: [{ ...policy.targets[0], family: 'outside-pilot' }] }))).toBeNull();
    expect(pilotGrantConfig('{broken')).toBeNull();
  });
});

it('confines the dedicated internal session to explicitly marked operations', async () => {
  const [{ default: Fastify }, { default: cookie }, { rbacPlugin }] = await Promise.all([
    import('fastify'), import('@fastify/cookie'), import('../src/auth/rbac'),
  ]);
  const app = Fastify();
  app.setSerializerCompiler(serializerCompiler);
  const db = {
    session: { findUnique: async () => ({
      id: 'fixture', audience: 'INTERNAL', revokedAt: null, expiresAt: new Date(Date.now() + 60_000),
      user: { id: actorId, clientId: tenantId, name: actor.name, mustChangePassword: false, status: 'ACTIVE', roles: ['ADMIN'] },
    }) },
    user: { findFirst: async () => owner },
  } as never;
  await app.register(cookie);
  await app.register(rbacPlugin, { db, pilot: { config: pilotGrantConfig(JSON.stringify(policy)), enabled: true, local: true } });
  app.post('/restricted-admin-action', { config: { access: ['ADMIN'] } }, async () => ({ entered: true }));
  app.post('/explicit-pilot-action', { config: { access: ['ADMIN'], delegatedPilot: 'POST /projects/:id/automation-task-drafts' } }, async () => ({ entered: true }));
  app.post('/projects', { config: { access: ['ADMIN'], delegatedPilot: 'POST /projects' } }, async () => ({ entered: true }));
  app.post('/projects/:id/automation-task-drafts', { config: { access: ['ADMIN'], delegatedPilot: 'POST /projects/:id/automation-task-drafts' } }, async (request) => request.pilotGrant?.proof);
  const request = (url: string, headers = {}) => app.inject({ url, method: 'POST', headers: { cookie: 'praxis_session=fixture', ...headers } });
  try {
    expect((await request('/restricted-admin-action', { 'x-delegated-grant': 'A-116' })).statusCode).toBe(403);
    expect((await request('/explicit-pilot-action')).statusCode).toBe(403);
    expect((await request('/projects')).statusCode).toBe(403);
    const success = await request(`/projects/${projectId}/automation-task-drafts`);
    expect(success.statusCode, success.body).toBe(200);
    expect(success.json()).toMatchObject({ actor_kind: 'delegated_automation', delegated_by: ownerId, grant_id: 'A-116' });
  } finally {
    await app.close();
  }
});

it('returns a checked, explicitly labelled approval provenance without rewriting the values identity', async () => {
  const { projectValuesStatus } = await import('../src/benchmark-v3/project-values');
  const { delegatedApprovalProof } = await import('../src/auth/delegated-pilot');
  const proof = delegatedApprovalProof({
    actor_kind: 'delegated_automation', delegated_by: ownerId, grant_id: 'A-116',
    reason: 'Delegated approval (automation on behalf of Vasudevan, owner grant A-116)',
  }, 'authoring.project_values.approve');
  const row = {
    revision: 1, sha256: bundleSha256, unmapped: [], approval: { approvedById: actorId, approvalProvenance: proof },
  } as never;
  expect(projectValuesStatus(row)).toEqual({
    revision: 1, sha256: bundleSha256, state: 'approved', approved_by: actorId,
    unmapped: [], approval_provenance: proof,
  });
  expect(() => projectValuesStatus({
    ...row as object,
    approval: { approvedById: actorId, approvalProvenance: { ...proof, delegated_by: projectId } },
  } as never)).toThrow();
  expect(projectValuesStatus({
    ...row as object,
    approval: { approvedById: ownerId, approvalProvenance: null },
  } as never)).not.toHaveProperty('approval_provenance');
});

it('uses only an exact persisted review-only target and rejects its rebind or forged family', async () => {
  const { validateDelegatedPilotProject } = await import('../src/benchmark-v3/delegated-pilot-project');
  const config = pilotGrantConfig(JSON.stringify(policy))!;
  const release = { clientId: tenantId, templateId: ownerId, templateKey: 'aml-uc1', bundleSha256, template: { status: 'PUBLISHED' } };
  const binding = { templateId: ownerId, bundleSha256, state: 'review_only' };
  const makeDb = (releaseRow = release, event = binding) => ({
    studioTemplateRelease: { findUnique: async () => releaseRow },
    projectStudioBindingEvent: { findFirst: async () => event },
    user: { findFirst: async () => owner },
  }) as never;
  const project = { id: projectId, clientId: tenantId, templateId: ownerId };
  await expect(validateDelegatedPilotProject(makeDb(), config, actor, project)).resolves.toEqual(release);
  await expect(validateDelegatedPilotProject(makeDb({ ...release, templateKey: 'aml-uc2' }), config, actor, project)).rejects.toThrow();
  await expect(validateDelegatedPilotProject(makeDb(release, { ...binding, bundleSha256: 'b'.repeat(64) }), config, actor, project)).rejects.toThrow();
  await expect(validateDelegatedPilotProject(makeDb(), config, actor, { ...project, id: ownerId })).rejects.toThrow();
});

it('requires an exact source for every writable procedure check and forbids unrelated authored fields', async () => {
  const { DelegatedTaskDraftRequest } = await import('../src/benchmark-v3/delegated-task-draft');
  const fixture = {
    task_id: ownerId, expected_revision: 0, bundle_sha256: bundleSha256,
    output: { title: 'Auditable fixture', procedure_rows: [{ check: 'scope', clause: 'SOP-01', needs_first: [], result_type: 'decision' }] },
    sources: [{ check: 'scope', document: 'SOP fixture', section: 'SOP-01', sha256: 'b'.repeat(64) }],
  };
  expect(DelegatedTaskDraftRequest.safeParse(fixture).success).toBe(true);
  expect(DelegatedTaskDraftRequest.safeParse({ ...fixture, sources: [] }).success).toBe(false);
  expect(DelegatedTaskDraftRequest.safeParse({ ...fixture, sources: [{ ...fixture.sources[0], check: 'unrelated' }] }).success).toBe(false);
  expect(DelegatedTaskDraftRequest.safeParse({ ...fixture, output: { ...fixture.output, hidden_answer: 'refused' } }).success).toBe(false);
  expect(DelegatedTaskDraftRequest.safeParse({ ...fixture, sources: [{ ...fixture.sources[0], row: 'Sheet A!5' }] }).success).toBe(false);
});

it('hashes a separately attributed delegated sign-off with exact source and subject pins', async () => {
  const { delegatedApprovalProof } = await import('../src/auth/delegated-pilot');
  const { checkedDelegatedTaskSignoff, delegatedTaskSignoff } = await import('../src/benchmark-v3/delegated-task-signoff');
  const proof = delegatedApprovalProof({
    actor_kind: 'delegated_automation', delegated_by: ownerId, grant_id: 'A-116',
    reason: 'Delegated approval (automation on behalf of Vasudevan, owner grant A-116)',
  }, 'authoring.sme.signoff');
  const identity = {
    signoff_id: projectId, project_id: projectId, task_id: tenantId, submission_id: ownerId, submission_version: 1,
    bundle_sha256: bundleSha256, subject_sha256: 'c'.repeat(64), authored_sha256: 'd'.repeat(64), coverage_rows_sha256: 'e'.repeat(64), scope: 'procedure' as const, actor_id: actorId,
    signed_at: '2026-12-08T03:30:00.000Z', approval_provenance: proof,
  };
  const record = delegatedTaskSignoff(identity);
  expect(record.signer_role).toBe('delegated_automation');
  expect(checkedDelegatedTaskSignoff(record)).toEqual(record);
  expect(() => checkedDelegatedTaskSignoff({ ...record, task_id: actorId })).toThrow();
  expect(() => checkedDelegatedTaskSignoff({ ...record, signer_role: 'SME' })).toThrow();
  expect(() => checkedDelegatedTaskSignoff({ ...record, approval_provenance: { ...proof, delegated_by: actorId } })).toThrow();
});
