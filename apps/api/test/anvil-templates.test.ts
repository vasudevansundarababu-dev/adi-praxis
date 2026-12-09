import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GOLDEN_KYC_EXAMPLE, KYC_ACCOUNT_OPENING_PROFILE, KYC_V2_TOOLS } from '@praxis/shared';
import { seed } from '../prisma/seed';
import { buildApp } from '../src/app';
import { ProjectValueImport } from '../src/benchmark-v3/project-values';
import { prepareHumanSuccessorExport } from '../src/benchmark-v3/project-export';
import { jcs, jcsSha256 } from '../src/anvil/jcs';
import { CANDIDATE_SESSION_COOKIE, createCandidateSession } from '../src/auth/sessions';
import { sha256 } from '../src/lib/crypto';
import { stubSelectionGate } from '../src/staffing/selection-gate';
import { anvilSpecChecks } from '../src/tasks/submission';
import { createCandidate, createClient, createUser, db, idem, login, resetDb, testConfig } from './helpers';

/**
 * Praxis template API for Anvil (Praxis-Anvil contract, approved 12 Nov 2026, section 5). Anvil proposes; Praxis checks
 * authorability, creates a draft for an Admin to publish, and records Anvil's qualification receipts. Mocks only: no
 * network, no model.
 */
function spec(over: { workflow?: string; profileId?: string; withTemplate?: boolean } = {}) {
  const id = over.profileId ?? `anvil-form-${randomUUID().slice(0, 8)}`;
  const workflow = over.workflow ?? `Anvil proposed workflow ${id}`;
  return {
    schemaVersion: 'praxis.template_spec.v1-proposed',
    requirement: { id: 'REQ-2026-041', channel: 'enterprise-banking', summary: 'Consumer account opening benchmark (synthetic).' },
    pack: {
      schemaVersion: 'praxis.golden_pack.v1',
      source: 'Anvil proposal (synthetic)',
      profile: { ...KYC_ACCOUNT_OPENING_PROFILE, profileId: id, catalogWorkflowName: workflow, handoverName: 'Anvil proposed form' },
      ...(over.withTemplate === false ? {} : { template: { domainName: 'Banking', primaryWork: 'Author one synthetic investigation with its reference and rubric.', verificationCriteria: 'Evidence, rules, reference and rubric agree.', humanGate: 'A person decides; the agent recommends.', skills: ['KYC'], defaultTptMinutes: 90 } }),
      examples: [{ name: 'Case 1', output: { ...GOLDEN_KYC_EXAMPLE, profile: { id, version: 1 } } }],
    },
    execution: {
      capabilityCatalogVersion: 'anvil-capabilities-0',
      environment: { adapter: 'mcp_replay' },
      tools: KYC_V2_TOOLS.map((name) => ({ name, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } })),
      evaluatorKinds: ['run_evidence', 'trace_check'],
      outputSchema: { type: 'object', properties: { recommendation: { type: 'string' } } },
    },
    skills: {
      authoring: { mandatory: ['KYC', 'CIP'], preferred: [], specialties: [], jurisdictions: ['US-NY'], languages: ['en'], certifications: [] },
      reviewing: { mandatory: ['KYC', 'CIP', 'Account opening'], preferred: [], specialties: [], jurisdictions: [], languages: ['en'], certifications: [] },
    },
  };
}

/** The pilot bound for these tests: 60 days ahead, so the 30-day default fits inside it. */
const BOUND = new Date(Date.now() + 60 * 86_400_000);

describe('Praxis template API for Anvil', () => {
  let app: FastifyInstance;
  let admin: string;
  let clientId: string;
  let anvilKey: string;
  const studio = new Map<string, object>();
  const studioReads: string[] = [];
  const gymReceipts = new Map<string, string>();

  beforeAll(async () => {
    app = await buildApp({
      config: testConfig({
        ANVIL_CREDENTIAL_NOT_AFTER: BOUND.toISOString(), STUDIO_API_URL: 'http://127.0.0.1:8071', STUDIO_INBOX_KEY: 'studio-test-read',
        RLGYM_API_URL: 'http://127.0.0.1:8072', RLGYM_WORKSPACE: 'human-proof', RLGYM_FORGE_CLIENT_KEY: 'test-receipt-service',
      }),
      db, pingRedis: async () => true, selectionGate: stubSelectionGate,
      outboundFetch: async (url, init) => {
        expect(init.method).toBe('GET');
        if (new URL(url).port === '8072') {
          expect(init.headers.Authorization).toBe('Bearer test-receipt-service');
          const bytes = gymReceipts.get(new URL(url).pathname);
          return bytes
            ? { status: 200, text: async () => bytes, headers: new Headers({ 'X-ADI-Content-SHA256': sha256(bytes) }) }
            : { status: 404, text: async () => '' };
        }
        expect(init.headers.Authorization).toBe('Bearer studio-test-read');
        studioReads.push(url);
        const content = studio.get(new URL(url).pathname);
        return { status: content ? 200 : 404, text: async () => JSON.stringify(content ?? { code: 'NOT_FOUND' }) };
      },
    });
  });
  beforeEach(async () => {
    await resetDb();
    studio.clear();
    gymReceipts.clear();
    studioReads.length = 0;
    const { client } = await seed(db, { SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'admin-password-123', TASKFLOW_PATH: '/none' });
    clientId = client.id;
    admin = await login(app, 'admin@test.local', 'admin-password-123');
    const issued = await app.inject({ method: 'POST', url: '/api/v1/api-clients', headers: { cookie: admin, ...idem() }, payload: { name: 'Anvil QA', kind: 'ANVIL' } });
    expect(issued.statusCode, issued.body).toBe(201);
    anvilKey = issued.json().key;
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  const anvil = (method: 'GET' | 'POST', url: string, payload?: object, key = anvilKey, extra: Record<string, string> = {}) =>
    app.inject({ method, url: `/api/v1/integrations/anvil/templates${url}`, headers: { authorization: `Bearer ${key}`, ...(method === 'POST' ? idem() : {}), ...extra }, ...(payload ? { payload } : {}) });

  it('requires tenant-scoped service access and a saved export for a human verification receipt', async () => {
    const url = `/api/v1/integrations/anvil/exports/projects/${randomUUID()}/${'a'.repeat(64)}/tasks/${randomUUID()}/human-verification`;
    expect((await app.inject({ method: 'GET', url, headers: { cookie: admin } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${anvilKey}` } })).statusCode).toBe(404);
  });

  it.each(['new destination', 'conflicting saved destination', 'owner-attributed acceptance'])('proves the exact ordinary human export with %s', async (scenario) => {
    const ownerEmail = 'admin@test.local';
    const owner = await db.user.findUniqueOrThrow({ where: { email: ownerEmail } });
    const colleague = await createUser(clientId, ['ADMIN']);
    const colleagueCookie = await login(app, colleague.email);
    await db.client.update({ where: { id: clientId }, data: { settings: { forge: { newFlow: true } } } });
    const candidate = await createCandidate(clientId);
    await db.smeUser.update({ where: { id: candidate.smeUserId }, data: { contactEmail: ownerEmail } });
    const { token } = await createCandidateSession(db, { clientId, smeUserId: candidate.smeUserId, ttlHours: 1 });
    const domain = await db.domain.create({ data: { clientId, name: 'Human export fixture' } });
    const specHash = 'b'.repeat(64);
    const bundleHash = 'c'.repeat(64);
    const template = await db.template.create({ data: {
      clientId, domainId: domain.id, lineageId: randomUUID(), workflowName: 'Scoped human export', version: 3,
      status: 'PUBLISHED', taskModes: ['AUTHORING'], anvilSpec: {
        requirement: { utility_template: { schema_version: 'adi.utility.template.v3', template_sha256: specHash } },
      },
    } });
    const project = await db.project.create({ data: {
      id: '44444444-4444-4444-8444-444444444444', clientId, templateId: template.id, templateVersion: 3, ownerId: owner.id, name: 'Human export QA', status: 'ACTIVE',
    } });
    await db.studioTemplateRelease.create({ data: {
      clientId, templateId: template.id, studioTemplateVersionId: randomUUID(), templateKey: 'aml-uc1',
      templateVersion: '3', templateSha256: specHash, bundleSha256: bundleHash, metricProtocolSha256: 'd'.repeat(64),
    } });
    await db.templateQualification.create({ data: {
      clientId, templateId: template.id, templateVersionHash: specHash, status: 'QUALIFIED',
      receiptId: 'test-qualification', receipt: {}, apiClientId: randomUUID(),
    } });
    const values = { clause_map: { check: 'rule' } };
    const valuesRow = await db.projectValuesRevision.create({ data: {
      clientId, projectId: project.id, templateId: template.id, revision: 1, sha256: jcsSha256(values),
      requirementsSha256: 'e'.repeat(64), values, unmapped: [], sources: [], proposerId: owner.id, proposedBy: 'admin',
    } });
    await db.projectValuesApproval.create({ data: { clientId, revisionId: valuesRow.id, approvedById: owner.id } });
    const policyBytes = JSON.stringify({ export: { project_id: project.id, library_revision: 1 } });
    await db.policyLibraryExport.create({ data: {
      clientId, projectId: project.id, revision: 1, exportId: 'human-proof-policy', contentSha256: sha256(policyBytes),
      bytes: policyBytes, bytesSha256: sha256(policyBytes), publishedRole: 'ADMIN', rules: 1, versions: 1, createdById: owner.id,
    } });
    const datasetBody = { synthetic: true };
    const dataset = { alias: 'fixture-human-export', version: 1, sha256: jcsSha256(datasetBody) };
    await db.studioDatasetVersion.create({ data: {
      clientId, ...dataset, envelope: { id: dataset.alias, version: '1', sha256: dataset.sha256, body: datasetBody },
    } });
    const revisionId = randomUUID();
    const releaseHash = 'f'.repeat(64);
    await db.projectStudioDatasetBinding.create({ data: {
      clientId, projectId: project.id, templateId: template.id, templateKey: 'aml-uc1', templateSpecSha256: specHash,
      templateRevisionId: revisionId, releaseSha256: releaseHash, bundleSha256: bundleHash,
      datasetAlias: dataset.alias, datasetVersion: dataset.version, datasetSha256: dataset.sha256,
      canonicalDigest: jcsSha256({
        release_sha256: releaseHash, bundle_sha256: bundleHash,
        template_revision: { revision_id: revisionId, template_key: 'aml-uc1', spec_sha256: specHash }, dataset,
      }),
    } });
    const authored = {
      title: 'Exact human task fixture', scenario: 'Synthetic case',
      type_sections: [], procedure_rows: [{ check: 'check', clause: 'rule', needs_first: [], result_type: 'boolean' }],
      human_reviews: [], coverage: ['coverage-1'],
    };
    const output = { authored, bundle_sha256: bundleHash, coverage_rows_sha256: '1'.repeat(64) };
    const task = await db.taskInstance.create({ data: {
      clientId, projectId: project.id, taskType: 'AUTHORING', status: 'SUBMITTED', output: authored,
      assignedToId: candidate.id, submittedAt: new Date(), revision: 4,
    } });
    const submission = await db.taskSubmission.create({ data: {
      id: '55555555-5555-4555-8555-555555555555', clientId, taskInstanceId: task.id, version: 1, output,
      checks: { bundle_sha256: bundleHash, rows_sha256: jcsSha256(authored.procedure_rows), receipt_sha256: '2'.repeat(64) },
    } });
    const signBoth = async (taskId: string) => {
      for (const scope of ['procedure', 'coverage_attestation']) {
        const signed = await app.inject({
          method: 'POST', url: `/api/v1/me/tasks/${taskId}/signoffs`,
          headers: { cookie: `${CANDIDATE_SESSION_COOKIE}=${token}`, ...idem() },
          payload: { attest: true, scope, bundle_sha256: bundleHash, submission_version: 1 },
        });
        expect(signed.statusCode, signed.body).toBe(201);
      }
    };
    await signBoth(task.id);
    // Newer signatures from the same SME on another task cannot satisfy this export.
    const unrelated = await db.taskInstance.create({ data: {
      clientId, projectId: project.id, taskType: 'AUTHORING', status: 'SUBMITTED', output: authored,
      assignedToId: candidate.id, submittedAt: new Date(),
    } });
    await db.taskSubmission.create({ data: { clientId, taskInstanceId: unrelated.id, version: 1, output } });
    await signBoth(unrelated.id);
    const checklist = { procedureUnderPolicy: true, humanReviewIdentified: true, coverageSupported: true };
    const decide = (cookie: string, expectedRevision = 4, extra: Record<string, unknown> = {}) => app.inject({
      method: 'POST', url: `/api/v1/projects/${project.id}/tasks/${task.id}/decision`,
      headers: { cookie, ...idem() },
      payload: { decision: 'APPROVE', expectedVersion: 1, expectedRevision, checklist, ...extra },
    });
    const exportProject = () => app.inject({
      method: 'POST', url: `/api/v1/projects/${project.id}/rlgym-exports`,
      headers: { cookie: admin, ...idem() }, payload: {},
    });
    expect((await decide(admin)).statusCode).toBe(403);
    expect((await exportProject()).statusCode).toBe(409);
    const selfAccepted = scenario === 'owner-attributed acceptance';
    const accepted = selfAccepted ? await app.inject({
      method: 'POST', url: `/api/v1/review/tasks/${task.id}/decision`, headers: { cookie: admin, ...idem() },
      payload: { decision: 'ACCEPT', expectedRevision: 4, checklist },
    }) : await decide(colleagueCookie);
    expect(accepted.statusCode, accepted.body).toBe(200);
    // Stand-in for the project's retained package and receipt from the previous delegated review.
    const historicalReference = { previous: 'delegated review fixture' };
    const historicalReferenceSha = jcsSha256(historicalReference);
    await db.benchmarkDelegatedReviewReference.create({ data: {
      clientId, projectId: project.id, reviewProjectId: randomUUID(), evidenceId: randomUUID(),
      bundleSha256: bundleHash, releaseSha256: releaseHash, body: historicalReference, sha256: historicalReferenceSha,
    } });
    const historicalBody = {
      schema_version: 'adi.forge.delegated-project-export.v1', project_id: project.id,
      delegated_review_reference_sha256: historicalReferenceSha, workspace: 'human-proof',
    };
    const historicalSha = jcsSha256(historicalBody);
    const historical = await db.benchmarkV3Export.create({ data: {
      clientId, projectId: project.id, gymProjectId: 'historical-project', workspace: 'human-proof',
      sha256: historicalSha, body: historicalBody, requestedById: owner.id,
    } });
    await db.benchmarkV3ExportReceipt.create({ data: {
      clientId, exportId: historical.id, receiptId: 'historical-fixture', sha256: 'a'.repeat(64), state: 'imported', body: {},
    } });
    const exportStatus = () => app.inject({
      method: 'GET', url: `/api/v1/projects/${project.id}/rlgym-export`, headers: { cookie: admin },
    });
    if (selfAccepted) {
      const oldRecord = await db.approvedTaskRecord.findFirstOrThrow({ where: { clientId, taskInstanceId: task.id } });
      expect(oldRecord.reviewerId).toBe(owner.id);
      const oldExport = await exportProject();
      expect(oldExport.statusCode).toBe(201);
      const oldSha: string = oldExport.json().export_sha256;
      const oldHumanPath = `/api/v1/integrations/anvil/exports/projects/${project.id}/${oldSha}/tasks/${task.id}/human-verification`;
      const oldPackage = await db.benchmarkV3Export.findUniqueOrThrow({ where: { clientId_sha256: { clientId, sha256: oldSha } } });
      const proofRequest = (url: string) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${anvilKey}` } });
      expect((await proofRequest(oldHumanPath)).statusCode).toBe(409);
      const view = (cookie: string) => app.inject({
        method: 'GET', url: `/api/v1/projects/${project.id}/forge-tasks/${task.id}`, headers: { cookie },
      });
      expect((await view(admin)).json()).toMatchObject({ canDecide: false, status: 'ACCEPTED' });
      expect((await view(colleagueCookie)).json()).toMatchObject({
        canDecide: true, status: 'ACCEPTED', expectedVersion: 1, expectedRevision: 5,
      });
      const conflicted = await createUser(clientId, ['ADMIN']);
      const conflictedCookie = await login(app, conflicted.email);
      await db.conflictDeclaration.create({ data: {
        clientId, smeUserId: candidate.smeUserId, reviewerId: conflicted.id, employerDescription: 'Declared fixture conflict',
      } });
      expect((await view(conflictedCookie)).json()).toMatchObject({ canDecide: false, status: 'ACCEPTED' });
      expect((await decide(conflictedCookie, 5)).statusCode).toBe(403);
      expect((await decide(admin, 5)).statusCode).toBe(403);
      expect((await decide(colleagueCookie, 4)).statusCode).toBe(409);
      expect((await decide(colleagueCookie, 5, { checklist: {} })).statusCode).toBe(400);
      expect((await decide(colleagueCookie, 5, { decision: 'REWORK', comments: [{ section: 'S1', text: 'Fixture' }] })).statusCode).toBe(409);
      const signoffsBefore = await db.benchmarkSmeSignoff.findMany({ where: { taskId: task.id }, orderBy: { id: 'asc' } });
      const projectBeforeReview = await db.project.findUniqueOrThrow({ where: { id: project.id } });
      const reviewed = await decide(colleagueCookie, 5);
      expect(reviewed.statusCode, reviewed.body).toBe(200);
      expect(await db.project.findUniqueOrThrow({ where: { id: project.id } })).toEqual(projectBeforeReview);
      expect(await db.outboxEvent.count({ where: { aggregateId: task.id, name: 'task.accepted' } })).toBe(1);
      const successor = await db.approvedTaskRecord.findFirstOrThrow({ where: { supersedesId: oldRecord.id } });
      expect(successor).toMatchObject({ output: oldRecord.output, candidateId: oldRecord.candidateId, reviewerId: colleague.id, authorTaskIndex: oldRecord.authorTaskIndex });
      expect(await db.approvedTaskRecord.findUniqueOrThrow({ where: { id: oldRecord.id } })).toEqual(oldRecord);
      expect(await db.taskSubmission.findMany({ where: { taskInstanceId: task.id } })).toEqual([submission]);
      expect(await db.benchmarkSmeSignoff.findMany({ where: { taskId: task.id }, orderBy: { id: 'asc' } })).toEqual(signoffsBefore);
      expect((await view(colleagueCookie)).json()).toMatchObject({ canDecide: false, status: 'ACCEPTED' });
      expect((await decide(colleagueCookie, 6)).statusCode).toBe(409);
      const staged = await exportProject();
      expect(staged.statusCode).toBe(201);
      expect(staged.json().export_sha256).not.toBe(oldSha);
      const newHuman = await proofRequest(oldHumanPath.replace(oldSha, staged.json().export_sha256));
      expect(newHuman.statusCode, newHuman.body).toBe(200);
      expect(newHuman.json()).toMatchObject({ approved_record_id: successor.id, submission_id: submission.id, submission_version: 1 });
      expect(await db.benchmarkV3Export.findUniqueOrThrow({ where: { id: oldPackage.id } })).toEqual(oldPackage);
      expect((await proofRequest(oldHumanPath)).statusCode).toBe(409);
      return;
    }
    const ready = await exportStatus();
    expect(ready.statusCode).toBe(200);
    const humanGymId = 'prj_19549995213a59c5a506681ef5128fb6'; // Python uuid5 with the same namespace and immutable submission name.
    expect(ready.json()).toMatchObject({ canExport: true, exported: false, v3: null, reason: null, rlgymProjectId: humanGymId });
    expect(ready.json()).not.toHaveProperty('approval_provenance');
    if (scenario === 'conflicting saved destination') {
      const exactProject = await db.project.findUniqueOrThrow({
        where: { id: project.id }, include: { template: { include: { studioRelease: true } } },
      });
      const record = await db.approvedTaskRecord.findFirstOrThrow({ where: { clientId, projectId: project.id } });
      const compiled = await prepareHumanSuccessorExport(db, exactProject, [record]);
      const body = { ...compiled.body, workspace: 'human-proof' };
      const previous = await db.benchmarkV3Export.create({ data: {
        clientId, projectId: project.id, gymProjectId: 'old-destination', workspace: body.workspace,
        sha256: jcsSha256(body), body, requestedById: owner.id,
      } });
      expect((await exportStatus()).json()).toMatchObject({
        canExport: false, exported: false, v3: null, reason: 'This saved export is pinned to a different RL Gym project.',
      });
      const rejected = await exportProject();
      expect(rejected.statusCode).toBe(409);
      expect(rejected.json().error).toBe('EXPORT_TARGET_MISMATCH');
      expect(await db.benchmarkV3Export.findUniqueOrThrow({ where: { id: previous.id } })).toEqual(previous);
      return;
    }
    const exported = await exportProject();
    expect(exported.statusCode, exported.body).toBe(201);
    const exportSha: string = exported.json().export_sha256;
    expect(exportSha).not.toBe(historicalSha);
    expect((await exportStatus()).json()).toMatchObject({
      canExport: true, v3: { export_sha256: exportSha, state: 'ready_for_pull' },
    });
    expect(await db.benchmarkV3Export.findUniqueOrThrow({ where: { id: historical.id } })).toEqual(historical);
    expect(await db.benchmarkV3ExportReceipt.count({ where: { exportId: historical.id } })).toBe(1);
    const readExport = (hash: string, suffix = '', key = anvilKey) => app.inject({
      method: 'GET', url: `/api/v1/integrations/anvil/exports/projects/${project.id}/${hash}${suffix}`,
      headers: { authorization: `Bearer ${key}` },
    });
    const base = await readExport(exportSha);
    expect(base.statusCode).toBe(200);
    expect(base.headers['x-adi-content-sha256']).toBe(exportSha);
    const humanPath = `/tasks/${task.id}/human-verification`;
    const human = await readExport(exportSha, humanPath);
    expect(human.statusCode, human.body).toBe(200);
    const proof = human.json();
    expect(human.body).toBe(jcs(proof));
    expect(human.headers['x-adi-content-sha256']).toBe(jcsSha256(proof));
    expect(proof).toMatchObject({
      schema_version: 'adi.forge.human-task-export-verification.v1', export_sha256: exportSha, task_id: task.id,
      submission_id: submission.id, submission_version: 1, submission_sha256: jcsSha256(output),
      coverage_rows_sha256: output.coverage_rows_sha256,
      coverage_approval_sha256: base.json().tasks[0].coverage_approval_sha256,
    });
    expect(proof.sme_signoffs.map(({ scope }: { scope: string }) => scope)).toEqual(['procedure', 'coverage_attestation']);
    expect(human.body).not.toContain(ownerEmail);
    expect(human.body).not.toContain(colleague.email);
    expect((await readExport(exportSha, humanPath)).body).toBe(human.body);

    const otherTenant = await createClient();
    const outsider = await createUser(otherTenant.id, ['ADMIN']);
    const outsiderCookie = await login(app, outsider.email);
    const foreign = await app.inject({
      method: 'POST', url: '/api/v1/api-clients', headers: { cookie: outsiderCookie, ...idem() },
      payload: { name: 'Foreign Anvil QA', kind: 'ANVIL' },
    });
    expect(foreign.statusCode).toBe(201);
    expect((await readExport(exportSha, humanPath, foreign.json().key)).statusCode).toBe(404);

    const stored = await db.benchmarkV3Export.findUniqueOrThrow({ where: { clientId_sha256: { clientId, sha256: exportSha } } });
    expect(stored.gymProjectId).toBe(humanGymId);
    const gymReceipt = { export_sha256: exportSha, receipt_id: 'human-reciprocal-fixture', state: 'imported' };
    const bytes = jcs(gymReceipt);
    gymReceipts.set(`/api/v1/workspaces/human-proof/projects/${humanGymId}/exports/${exportSha}/receipt`, bytes);
    const delivered = await app.inject({
      method: 'POST', url: '/api/v1/integrations/rl-gym/export-receipts',
      headers: { authorization: `Bearer ${anvilKey}` }, payload: {
        export_sha256: exportSha, receipt_id: gymReceipt.receipt_id, receipt_sha256: sha256(bytes),
      },
    });
    expect(delivered.statusCode, delivered.body).toBe(201);
    expect((await exportStatus()).json()).toMatchObject({
      exported: true, v3: { export_sha256: exportSha, state: 'imported', receipt_id: gymReceipt.receipt_id },
    });
    const savedBody = base.json<{
      schema_version: string;
      tasks: { revision_chain: { sha256: string }[]; coverage_approval_sha256: string }[];
      sme_signoffs: { signoff_id: string }[];
    }>();
    const mutations: ((body: typeof savedBody) => void)[] = [
      (body) => { body.tasks[0]!.revision_chain[0]!.sha256 = '3'.repeat(64); },
      (body) => { body.tasks[0]!.coverage_approval_sha256 = '4'.repeat(64); },
      (body) => { body.sme_signoffs[0]!.signoff_id = randomUUID(); },
      (body) => { body.schema_version = 'adi.forge.delegated-project-export.v1'; },
    ];
    for (const mutate of mutations) {
      const body = structuredClone(savedBody);
      mutate(body);
      const hash = jcsSha256(body);
      await db.benchmarkV3Export.create({ data: {
        clientId, projectId: project.id, gymProjectId: stored.gymProjectId, workspace: stored.workspace,
        sha256: hash, body, requestedById: owner.id,
      } });
      expect((await readExport(hash, humanPath)).statusCode).toBe(409);
    }
  });

  function releaseFixture(backlink?: string, version = 7, key = 'kyc-k1') {
    const identity = { key, version };
    const template = { ...identity, sha256: jcsSha256(identity) };
    const unsigned = { template, compiler_version: 'studio-v3-test', release_gate_results: [] };
    const bundle_sha256 = jcsSha256(unsigned);
    const protocol = { schema_id: 'rlgym.enterprise-metrics.v1', studio_evidence_sha256: backlink ?? bundle_sha256 };
    const metric_protocol_ref = { sha256: jcsSha256(protocol) };
    const ref = { template_version_id: randomUUID(), bundle_sha256, metric_protocol_ref };
    studio.set(`/api/v1/compiled-bundles/${bundle_sha256}`, { ...unsigned, metric_protocol_ref });
    studio.set(`/api/v1/metric-protocols/${metric_protocol_ref.sha256}`, protocol);
    return { ref, template };
  }

  it('A200 REQ-I5 reserves once before compilation and consumes the exact native task on review-only setup', async () => {
    const { ref, template } = releaseFixture(undefined, 9, 'aml-uc1');
    const sme = await db.smeUser.create({ data: { clientId, displayName: 'Scoped reservation fixture' } });
    await db.candidate.create({ data: { clientId, smeUserId: sme.id, specialties: [], jurisdictions: [], skills: [] } });
    const owner = await db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } });
    const delegate = await createUser(clientId, ['ADMIN']);
    await db.user.update({ where: { id: delegate.id }, data: { name: 'Automation (delegated by Vasudevan, 2026-12-08 02:14 UTC, pilot)' } });
    const reservation = {
      family: 'aml-uc1', studio_template_version_id: ref.template_version_id,
      template_sha256: template.sha256, sme_user_id: sme.id,
    };
    const projectId = randomUUID();
    const make = (targets: object[]) => buildApp({
      config: testConfig({
        APP_ENV: 'local', DELEGATED_PILOT_ACTOR_ENABLED: 'true',
        DELEGATED_PILOT_ACTOR_GRANT: JSON.stringify({
          grant_id: 'A-116', tenant_id: clientId, actor_id: delegate.id, owner_id: owner.id,
          operations: ['POST /projects'], targets, task_reservations: [reservation],
        }),
        STUDIO_API_URL: 'http://127.0.0.1:8071', STUDIO_INBOX_KEY: 'studio-test-read',
      }),
      db, pingRedis: async () => true, selectionGate: stubSelectionGate,
      outboundFetch: async (url) => {
        const body = studio.get(new URL(url).pathname);
        return { status: body ? 200 : 404, text: async () => JSON.stringify(body ?? {}) };
      },
    });
    const reserve = await make([]);
    let consume: FastifyInstance | undefined;
    try {
      const cookie = await login(reserve, delegate.email);
      const post = (server: FastifyInstance, payload: object, headers = idem()) => server.inject({
        method: 'POST', url: '/api/v1/projects', headers: { cookie, ...headers }, payload,
      });
      const body = { task_reservation: reservation };
      const key = idem();
      const created = await post(reserve, body, key);
      expect(created.statusCode, created.body).toBe(201);
      const saved = created.json();
      expect(saved.reservation).toMatchObject({
        schema_version: 'adi.forge.task-reservation.v1', family: 'aml-uc1',
        studio_template_version_id: ref.template_version_id, template_sha256: template.sha256,
        logical_alias: 'ordinary-aml-uc1', revision: 1,
      });
      expect(saved.sha256).toBe(jcsSha256(saved.reservation));
      expect((await post(reserve, body, key)).json()).toEqual(saved);
      const changedBody = { task_reservation: { ...reservation, template_sha256: '0'.repeat(64) } };
      expect((await post(reserve, changedBody, key)).statusCode).toBe(403);
      const repeat = await post(reserve, body);
      expect(repeat.statusCode, repeat.body).toBe(200);
      expect(repeat.json()).toEqual(saved);
      expect((await post(reserve, { task_reservation: { ...reservation, sme_user_id: randomUUID() } })).statusCode).toBe(403);
      const pulled = await app.inject({
        method: 'GET', url: `/api/v1/integrations/studio/task-reservations/${saved.sha256}`,
        headers: { authorization: `Bearer ${anvilKey}` },
      });
      expect(pulled.statusCode, pulled.body).toBe(200);
      expect(pulled.headers['x-adi-content-sha256']).toBe(saved.sha256);
      expect(pulled.json()).toEqual(saved.reservation);
      expect(await db.taskInstance.findUnique({ where: { id: saved.reservation.task_id } })).toBeNull();

      const protocol = (task_id: string, revision: number) => ({
        schema_id: 'rlgym.enterprise-metrics.v1', studio_evidence_sha256: ref.bundle_sha256,
        cases: Array.from({ length: 16 }, (_, index) => ({ task_id, revision, case_id: `case-${index}` })),
      });
      const verifyWith = (p: object) => {
        const metric_protocol_ref = { sha256: jcsSha256(p) };
        const path = `/api/v1/compiled-bundles/${ref.bundle_sha256}`;
        studio.set(path, { ...studio.get(path), metric_protocol_ref });
        studio.set(`/api/v1/metric-protocols/${metric_protocol_ref.sha256}`, p);
        return { name: 'A200 exact scope', review_only: {
          ...ref, metric_protocol_ref, sme_user_ids: [sme.id], reason: 'Scoped fixture',
          task_reservation_sha256: saved.sha256,
        } };
      };
      consume = await make([{ project_id: projectId, family: 'aml-uc1', stage: 'review_only',
        bundle_sha256: ref.bundle_sha256, sme_user_ids: [sme.id], task_reservation_sha256: saved.sha256 }]);
      for (const wrong of [protocol(saved.reservation.task_id, 2), protocol('ordinary-aml-uc1', 1)]) {
        expect((await post(consume, verifyWith(wrong))).statusCode).toBe(409);
      }
      const exact = verifyWith(protocol(saved.reservation.task_id, 1));
      expect((await post(consume, { ...exact, review_only: { ...exact.review_only, bundle_sha256: 'b'.repeat(64) } })).statusCode).toBe(403);
      const completed = await post(consume, exact);
      expect(completed.statusCode, completed.body).toBe(201);
      expect(completed.json().id).toBe(projectId);
      expect(await db.taskInstance.findUniqueOrThrow({ where: { id: saved.reservation.task_id } })).toMatchObject({
        projectId, revision: 0, input: { studio_task_reservation_sha256: saved.sha256 },
      });
      expect((await post(consume, exact)).statusCode).toBe(409);
      const anotherProject = randomUUID();
      const other = await make([{ project_id: anotherProject, family: 'aml-uc1', stage: 'review_only',
        bundle_sha256: ref.bundle_sha256, sme_user_ids: [sme.id], task_reservation_sha256: saved.sha256 }]);
      try {
        const refused = await post(other, { ...exact, name: 'A200 duplicated target' });
        expect(refused.statusCode, refused.body).toBe(409);
        expect(refused.json().error).toBe('TASK_RESERVATION_MISMATCH');
        expect(await db.project.findUnique({ where: { id: anotherProject } })).toBeNull();
      } finally {
        await other.close();
      }
      const { verifiedConsumedTaskReservation } = await import('../src/benchmark-v3/task-reservation');
      const verifiedRelease = {
        templateKey: template.key, studioTemplateVersionId: ref.template_version_id,
        templateSha256: template.sha256, bundleSha256: ref.bundle_sha256,
      };
      const taskId = saved.reservation.task_id;
      await expect(verifiedConsumedTaskReservation(db, clientId, projectId, verifiedRelease, taskId, 1, saved.sha256))
        .resolves.toBe(saved.sha256);
      await expect(verifiedConsumedTaskReservation(db, clientId, projectId, verifiedRelease, taskId, 2, saved.sha256))
        .rejects.toThrow('The task reservation does not match');
      await expect(verifiedConsumedTaskReservation(db, clientId, projectId, verifiedRelease, taskId, 1, undefined))
        .rejects.toThrow('The task reservation does not match');
      const events = await db.auditEvent.findMany({ where: { clientId, entityType: 'TaskReservation' } });
      expect(events.filter(({ action }) => action === 'benchmark.task_reserved')).toHaveLength(1);
      expect(events.filter(({ action }) => action === 'benchmark.task_reservation_consumed')).toHaveLength(1);
    } finally {
      await reserve.close();
      await consume?.close();
    }
  });

  it('REQ-I2 REQ-I5 registers a read-only Studio template and qualifies its exact hash', async () => {
    const { ref, template } = releaseFixture();
    const once = idem();
    const received = await anvil('POST', '/proposals', ref, anvilKey, once);
    expect(received.statusCode, received.body).toBe(201);
    const proposal = received.json().data;
    expect(proposal).toMatchObject({
      status: 'published', template_sha256: template.sha256, template_version_hash: template.sha256,
      studio_template_version_id: ref.template_version_id, bundle_sha256: ref.bundle_sha256,
      metric_protocol_ref: ref.metric_protocol_ref,
    });
    const replay = await anvil('POST', '/proposals', ref, anvilKey, once);
    expect(replay.statusCode, replay.body).toBe(201);
    expect(studioReads.map((url) => new URL(url).pathname)).toEqual([
      `/api/v1/compiled-bundles/${ref.bundle_sha256}`, `/api/v1/metric-protocols/${ref.metric_protocol_ref.sha256}`,
    ]);
    const duplicate = await anvil('POST', '/proposals', ref);
    expect(duplicate.statusCode, duplicate.body).toBe(200);
    expect(duplicate.json().data.proposal_id).toBe(proposal.proposal_id);

    const patch = await app.inject({
      method: 'PATCH', url: `/api/v1/templates/${proposal.template_version_id}`,
      headers: { cookie: admin, ...idem() }, payload: { workflowName: 'Other' },
    });
    expect(patch.statusCode, patch.body).toBe(409);
    expect(patch.json().error).toBe('STUDIO_TEMPLATE_READ_ONLY');
    const input = {
      template_id: proposal.template_id, version: proposal.version, template_version_hash: template.sha256,
      status: 'QUALIFIED', receipt_id: 'fixture-qualification-1', receipt: { bundle_sha256: ref.bundle_sha256 },
    };
    const wrong = await anvil('POST', '/qualifications', { ...input, template_version_hash: '0'.repeat(64) });
    expect(wrong.statusCode, wrong.body).toBe(409);
    const qualified = await anvil('POST', '/qualifications', input);
    expect(qualified.statusCode, qualified.body).toBe(201);
    expect(qualified.json().data).toMatchObject({ template_version_hash: template.sha256, status: 'QUALIFIED' });
    const read = await anvil('GET', `/proposals/${proposal.proposal_id}`);
    expect(read.json().data).toMatchObject({ ...proposal, qualification: 'qualified' });
    const catalog = await app.inject({ method: 'GET', url: '/api/v1/templates/studio-releases', headers: { cookie: admin } });
    expect(catalog.statusCode, catalog.body).toBe(200);
    expect(catalog.json().items).toMatchObject([{
      key: template.key, version: String(template.version), bundleSha256: ref.bundle_sha256, receiptId: input.receipt_id,
    }]);
  });

  it('REQ-I2 REQ-I5 refuses pushed release content and protocol backlink mismatches', async () => {
    const invalid = releaseFixture('0'.repeat(64));
    const pushed = await anvil('POST', '/proposals', { ...invalid.ref, content: invalid.template });
    expect(pushed.statusCode, pushed.body).toBe(422);
    expect(studioReads).toEqual([]);
    const mismatch = await anvil('POST', '/proposals', invalid.ref);
    expect(mismatch.statusCode, mismatch.body).toBe(422);
    expect(mismatch.json().error).toBe('STUDIO_PROTOCOL_MISMATCH');
    expect(await db.studioTemplateRelease.count({ where: { clientId } })).toBe(0);
  });

  it('REQ-B3 REQ-R2 REQ-E5 pins a qualified release and audits a same-project rebind', async () => {
    async function register(version: number) {
      const { ref, template } = releaseFixture(undefined, version);
      const created = await anvil('POST', '/proposals', ref);
      expect(created.statusCode, created.body).toBe(201);
      const proposal = created.json().data;
      return {
        pin: { key: template.key, version, bundle_sha256: ref.bundle_sha256 },
        id: proposal.template_version_id,
        qualification: {
          template_id: proposal.template_id, version: proposal.version, template_version_hash: template.sha256,
          status: 'QUALIFIED', receipt_id: `fixture-release-${version}`, receipt: { bundle_sha256: ref.bundle_sha256 },
        },
      };
    }
    const staff = (method: 'POST' | 'PATCH' | 'GET', path: string, payload?: object) =>
      app.inject({ method, url: `/api/v1${path}`, headers: { cookie: admin, ...idem() }, ...(payload ? { payload } : {}) });
    const initial = await register(7);
    const before = await staff('POST', '/projects', { name: 'Pinned KYC', template: initial.pin });
    expect(before.statusCode, before.body).toBe(409);
    expect(before.json().error).toBe('STUDIO_TEMPLATE_NOT_QUALIFIED');
    expect((await anvil('POST', '/qualifications', initial.qualification)).statusCode).toBe(201);
    expect((await staff('GET', '/templates/studio-releases')).json().items).toContainEqual(expect.objectContaining({
      id: initial.id, key: initial.pin.key, version: '7', bundleSha256: initial.pin.bundle_sha256, qualification: 'qualified',
      template: expect.objectContaining({ id: initial.id, status: 'PUBLISHED' }),
    }));
    const wrong = await staff('POST', '/projects', { name: 'Pinned KYC', template: { ...initial.pin, bundle_sha256: '0'.repeat(64) } });
    expect(wrong.json().error).toBe('STUDIO_TEMPLATE_PIN_MISMATCH');

    const made = await staff('POST', '/projects', {
      name: 'Pinned KYC', template_key: initial.pin.key, template_version: initial.pin.version, bundle_sha256: initial.pin.bundle_sha256,
    });
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json().id;
    expect(made.json().template).toEqual({ ...initial.pin, version: '7' });
    const next = await register(8);
    expect((await staff('GET', `/projects/${id}/setup/move`)).json().targets).toEqual([]);
    expect((await anvil('POST', '/qualifications', next.qualification)).statusCode).toBe(201);

    const change = `/projects/${id}/setup/move`;
    expect((await staff('GET', change)).json().targets).toEqual([{ ...next.pin, version: '8' }]);
    const noReason = await staff('POST', change, { template: next.pin });
    expect(noReason.statusCode, noReason.body).toBe(400);
    const patch = await staff('PATCH', `/projects/${id}`, { templateId: next.id });
    expect(patch.json().error).toBe('USE_PROJECT_REBIND');
    const move = await staff('POST', change, { template: next.pin, reason: 'Adopt the revised procedure.' });
    expect(move.statusCode, move.body).toBe(200);
    expect(move.json()).toEqual({ id, moved: true, template: { ...next.pin, version: '8' } });
    expect((await staff('GET', `/projects/${id}`)).json().templateId).toBe(next.id);
    expect(await db.project.count({ where: { clientId, name: 'Pinned KYC' } })).toBe(1);
    const recorded = await db.auditEvent.findFirstOrThrow({ where: { clientId, entityId: id, action: 'project.studio_template_rebound' } });
    expect(recorded.after).toMatchObject({ template: { ...next.pin, version: '8' }, reason: 'Adopt the revised procedure.' });
    expect(recorded.before).toMatchObject({ template: { ...initial.pin, version: '7' } });
  });

  it('REQ-B3 REQ-R2 REQ-S2 proposes immutable values, lists gaps and requires Admin approval', async () => {
    const { ref, template } = releaseFixture();
    const registered = await anvil('POST', '/proposals', ref);
    expect(registered.statusCode, registered.body).toBe(201);
    const { template_id, version } = registered.json().data;
    const qualified = await anvil('POST', '/qualifications', {
      template_id, version, template_version_hash: template.sha256, status: 'QUALIFIED',
      receipt_id: 'fixture-k1-values', receipt: { bundle_sha256: ref.bundle_sha256 },
    });
    expect(qualified.statusCode, qualified.body).toBe(201);
    const pm = await login(app, (await createUser(clientId, ['PM'])).email);
    const staff = (cookie: string, method: 'GET' | 'POST', route: string, payload?: object, extra?: Record<string, string>) =>
      app.inject({ method, url: `/api/v1${route}`, headers: { cookie, ...idem(), ...extra }, ...(payload ? { payload } : {}) });
    const created = await staff(pm, 'POST', '/projects', {
      name: 'KYC values project', template: { key: template.key, version: template.version, bundle_sha256: ref.bundle_sha256 },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().id;
    expect(created.json().values).toMatchObject({ state: 'missing', revision: null });
    const imports = `/projects/${id}/setup/imports`;
    const apiRoot = `/api/v1/integrations/studio/policy-libraries/${id}/revisions`;
    const submit = { proposed_by: 'skill', task_run_id: 'fixture-plan-run', sources: [{ name: 'policy.md', sha256: '0'.repeat(64) }] };

    const requires = { clause_ids: ['K1-TRIAGE', 'K-MINOR-AGE'], threshold_keys: ['adult_age_years'], reviewer_roles: ['independent-review'] };
    studio.set(`/api/v1/compiled-bundles/${ref.bundle_sha256}/project-value-requirements`, { bundle_sha256: ref.bundle_sha256, requirements_sha256: '0'.repeat(64), requirements: requires });
    expect((await staff(pm, 'POST', imports, { ...submit, values: {} })).json().error).toBe('VALUES_REQUIREMENTS_MISMATCH');
    studio.set(`/api/v1/compiled-bundles/${ref.bundle_sha256}/project-value-requirements`, { bundle_sha256: ref.bundle_sha256, requirements_sha256: jcsSha256(requires), requirements: requires });
    expect((await staff(pm, 'GET', `/projects/${id}/setup/value-requirements`)).json()).toEqual({
      bundle_sha256: ref.bundle_sha256, requirements_sha256: jcsSha256(requires), requirements: requires,
    });
    const blocked = await staff(pm, 'POST', imports, { ...submit, values: { clause_map: { 'K1-TRIAGE': 'BANK-1' } } });
    expect(blocked.statusCode, blocked.body).toBe(201);
    expect(blocked.json()).toMatchObject({ revision: 1, state: 'blocked', unmapped: ['clause:K-MINOR-AGE', 'reviewer_role:independent-review', 'threshold:adult_age_years'] });
    const denied = await staff(admin, 'POST', `/projects/${id}/setup/values/1/approve`, {});
    expect(denied.json().error).toBe('VALUES_UNMAPPED');

    const body = {
      ...submit,
      values: {
        clause_map: { 'K1-TRIAGE': 'BANK-1', 'K-MINOR-AGE': { status: 'not_applicable', reason: 'The selected process scope excludes minors.' } },
        thresholds: { adult_age_years: 18 },
        escalation_roles: { 'independent-review': 'operations-approver' },
        extra_bank_gates: [],
      },
    };
    const once = idem();
    const draft = await staff(pm, 'POST', imports, body, once);
    expect(draft.statusCode, draft.body).toBe(201);
    expect(draft.json()).toMatchObject({ revision: 2, sha256: jcsSha256(body.values), state: 'draft', approved_by: null });
    expect((await staff(pm, 'POST', imports, body, once)).json()).toEqual(draft.json());
    expect(await db.projectValuesRevision.count({ where: { projectId: id } })).toBe(2);
    const studioRead = () => app.inject({ method: 'GET', url: `${apiRoot}/2`, headers: { authorization: `Bearer ${anvilKey}` } });
    expect((await studioRead()).json()).not.toHaveProperty('values');

    const approval = `/projects/${id}/setup/values/2/approve`;
    expect((await staff(pm, 'POST', approval, {})).statusCode).toBe(403);
    const approved = await staff(admin, 'POST', approval, {});
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.json()).toMatchObject({ state: 'approved', approved_by: expect.any(String) });
    const read = await studioRead();
    expect(read.statusCode, read.body).toBe(200);
    expect(read.headers['x-policy-library-sha256']).toBe(jcsSha256(body.values));
    expect(read.json()).toMatchObject({ ...approved.json(), project_id: id, bundle_sha256: ref.bundle_sha256, values: body.values });
    expect((await staff(pm, 'GET', `/projects/${id}`)).json().values).toEqual(approved.json());
    const row = await db.projectValuesRevision.findFirstOrThrow({ where: { projectId: id, revision: 2 } });
    await expect(db.projectValuesRevision.update({ where: { id: row.id }, data: { values: {} } })).rejects.toThrow(/append.only/i);
  });

  it.each(['kyc-k3', 'kyc-k4'])('REQ-I5 A176 imports periodic review Values only for the pinned K3 scope (%s)', async (family) => {
    const { ref } = releaseFixture(undefined, 7, family);
    const requirements = { clause_ids: [], threshold_keys: [], reviewer_roles: [] };
    studio.set(`/api/v1/compiled-bundles/${ref.bundle_sha256}/project-value-requirements`, {
      bundle_sha256: ref.bundle_sha256, requirements_sha256: jcsSha256(requirements), requirements,
    });
    const sme = await db.smeUser.create({ data: { clientId, displayName: 'Review fixture' } });
    await db.candidate.create({ data: { clientId, smeUserId: sme.id, specialties: [], jurisdictions: [], skills: [] } });
    const owner = await db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } });
    const actor = await createUser(clientId, ['ADMIN']);
    await db.user.update({ where: { id: actor.id }, data: { name: 'Automation (delegated by Vasudevan, 2026-12-08 02:14 UTC, pilot)' } });
    const value = (number: number) => ({ value: number, label: 'pilot value, pending SME confirmation' });
    const input = {
      values: { pilot_periodic_review: {
        refresh_interval_months_by_risk_tier: { high: value(12), medium: value(24), low: value(36) },
        cure_period_calendar_days: value(30),
        risk_basis: {
          purpose: 'risk_tiering_only',
          section: 'FFIEC BSA/AML Manual — Customer Due Diligence, Ongoing Monitoring',
          url: 'https://bsaaml.ffiec.gov/manual/AssessingComplianceWithBSARegulatoryRequirements/02',
        },
      } },
      sources: [{ name: 'A176 owner-set K3 Values', sha256: 'a'.repeat(64) }],
    };
    const projectId = randomUUID();
    const delegated = await buildApp({
      config: testConfig({
        APP_ENV: 'local', DELEGATED_PILOT_ACTOR_ENABLED: 'true', STUDIO_API_URL: 'http://127.0.0.1:8071',
        STUDIO_INBOX_KEY: 'studio-test-read',
        DELEGATED_PILOT_ACTOR_GRANT: JSON.stringify({
          grant_id: 'A-116', tenant_id: clientId, actor_id: actor.id, owner_id: owner.id,
          operations: ['POST /projects', 'POST /projects/:projectId/setup/imports', 'GET /projects/:projectId/setup/values'],
          targets: [{
            project_id: projectId, family, bundle_sha256: ref.bundle_sha256, stage: 'review_only', sme_user_ids: [sme.id],
            values_import_sha256: jcsSha256(ProjectValueImport.parse(input)),
          }],
        }),
      }),
      db, pingRedis: async () => true, selectionGate: stubSelectionGate,
      outboundFetch: async (url) => {
        const content = studio.get(new URL(url).pathname);
        return { status: content ? 200 : 404, text: async () => JSON.stringify(content ?? {}) };
      },
    });
    try {
      const cookie = await login(delegated, actor.email);
      const create = await delegated.inject({
        method: 'POST', url: '/api/v1/projects', headers: { cookie, ...idem() },
        payload: { name: 'Periodic review fixture', review_only: { ...ref, sme_user_ids: [sme.id], reason: 'Exact A176 fixture' } },
      });
      expect(create.statusCode, create.body).toBe(201);
      const path = `/api/v1/projects/${projectId}/setup`;
      const unscoped = await app.inject({ method: 'POST', url: `${path}/imports`, headers: { cookie: admin, ...idem() }, payload: input });
      expect(unscoped.statusCode, unscoped.body).toBe(403);
      const inserted = await delegated.inject({
        method: 'POST', url: `${path}/imports`, headers: { cookie, ...idem() }, payload: input,
      });
      if (family === 'kyc-k4') {
        expect(inserted.statusCode, inserted.body).toBe(403);
        expect(await db.projectValuesRevision.count({ where: { projectId } })).toBe(0);
        return;
      }
      expect(inserted.statusCode, inserted.body).toBe(201);
      const read = await delegated.inject({ method: 'GET', url: `${path}/values`, headers: { cookie } });
      expect(read.statusCode, read.body).toBe(200);
      expect(read.json()).toMatchObject({
        revision: 1, sha256: jcsSha256(ProjectValueImport.parse(input).values), values: input.values, sources: input.sources,
      });
      expect(inserted.json().sha256).toBe(read.json().sha256);
    } finally {
      await delegated.close();
    }
  });

  it('A-116 A-119 A-120 REQ-I5 labels delegated review and attaches only its exact qualified release to a distinct ordinary project', async () => {
    const { ref, template } = releaseFixture(undefined, 7, 'aml-uc1');
    const sme = await db.smeUser.create({ data: { clientId, displayName: 'Review fixture' } });
    await db.candidate.create({ data: { clientId, smeUserId: sme.id, specialties: [], jurisdictions: [], skills: [] } });
    const staff = (method: 'GET' | 'POST', route: string, payload?: object) => app.inject({
      method, url: `/api/v1${route}`, headers: { cookie: admin, ...idem() }, ...(payload === undefined ? {} : { payload }),
    });
    const reviewOnly = { ...ref, sme_user_ids: [sme.id], reason: 'Fixture pre-release review' };
    const other = await staff('POST', '/projects', { name: 'Other Values fixture', review_only: reviewOnly });
    expect(other.statusCode, other.body).toBe(201);
    const projectId = randomUUID();
    const targetId = randomUUID();
    const requires = { clause_ids: ['fixture-clause'], threshold_keys: [], reviewer_roles: [] };
    studio.set(`/api/v1/compiled-bundles/${ref.bundle_sha256}/project-value-requirements`, {
      bundle_sha256: ref.bundle_sha256, requirements_sha256: jcsSha256(requires), requirements: requires,
    });
    expect((await staff('POST', `/projects/${other.json().id}/setup/imports`, { values: {} })).statusCode).toBe(201);
    const owner = await db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } });
    const delegate = await createUser(clientId, ['ADMIN']);
    await db.user.update({ where: { id: delegate.id }, data: { name: 'Automation (delegated by Vasudevan, 2026-12-08 02:14 UTC, pilot)' } });
    const valuesInput = {
      values: { clause_map: { 'fixture-clause': 'verified-fixture-policy' } },
      sources: [{ name: 'fixture-values.md', sha256: 'a'.repeat(64) }],
    };
    const publishedBody = {
      schema_version: 'adi.utility.policy-library.v1.3', library_id: 'fixture-source-library',
      export: { project_id: other.json().id, library_revision: 1 },
      rules: [{ rule_id: 'verified-fixture-policy', title: 'Fixture rule' }],
    };
    const publishedSha = jcsSha256(publishedBody);
    await db.policyLibraryExport.create({ data: {
      clientId, projectId: other.json().id, revision: 1, exportId: randomUUID(), contentSha256: publishedSha, bytes: jcs(publishedBody),
      bytesSha256: publishedSha, rules: 1, versions: 0, createdById: owner.id, publishedRole: 'ADMIN',
    } });
    const policySource = { source_project_id: other.json().id, revision: 1, export_sha256: publishedSha };
    const createOrdinary = { name: 'Ordinary reference fixture', template: { key: template.key, version: template.version, bundle_sha256: ref.bundle_sha256 } };
    const sourcedDraft = {
      output: {
        title: 'Sourced fixture', scenario: 'Synthetic case', type_sections: [], human_reviews: [],
        procedure_rows: [{ check: 'scope', clause: 'SOP-01', needs_first: [], result_type: 'decision' }], coverage: ['base'],
      },
      sources: [{ check: 'scope', document: 'Reusable source SOP', section: 'SOP-01', sha256: 'd'.repeat(64) }],
    };
    let coverageAvailable = false;
    const delegated = await buildApp({
      config: testConfig({
        APP_ENV: 'local', DELEGATED_PILOT_ACTOR_ENABLED: 'true',
        DELEGATED_PILOT_ACTOR_GRANT: JSON.stringify({ grant_id: 'A-116', tenant_id: clientId, actor_id: delegate.id, owner_id: owner.id, operations: [
          'GET /projects/:id/automation-task-drafts', 'POST /projects/:id/automation-task-drafts',
          'POST /projects/:id/automation-task-drafts/:taskId/signoffs', 'POST /projects/:projectId/setup/values/:revision/approve',
          'POST /projects/:id/delegated-review-reference', 'POST /projects/:id/activate-benchmark', 'POST /projects', 'POST /projects/:projectId/setup/imports',
          'POST /projects/:projectId/policy/library-exports/source-link', 'POST /projects/:id/rlgym-exports', 'GET /projects/:id/rlgym-export',
        ], targets: [
          { project_id: projectId, family: template.key, bundle_sha256: ref.bundle_sha256, stage: 'review_only',
            sme_user_ids: [sme.id], values_import_sha256: jcsSha256(ProjectValueImport.parse(valuesInput)), source_policy: policySource,
            task_draft_sha256: jcsSha256(sourcedDraft) },
          { project_id: targetId, family: template.key, bundle_sha256: ref.bundle_sha256, stage: 'ordinary' },
        ] }),
        STUDIO_API_URL: 'http://127.0.0.1:8071', STUDIO_INBOX_KEY: 'studio-test-read',
        RLGYM_API_URL: 'http://127.0.0.1:8072', RLGYM_WORKSPACE: 'delegated-fixture', RLGYM_FORGE_CLIENT_KEY: 'fixture-rlgym-from-authoring',
      }),
      db, pingRedis: async () => true, selectionGate: stubSelectionGate,
      studioTaskAuthoring: {
        view: async () => null,
        compile: async (bundle_sha256, { rows_sha256 }) => {
          const issues: never[] = [];
          return { issues, receipt: { bundle_sha256, rows_sha256, receipt_sha256: jcsSha256({ bundle_sha256, rows_sha256, issues }) } };
        },
        coverageRows: async (bundle_sha256) => {
          if (!coverageAvailable) return null;
          const projection = { bundle_sha256, rows: [{ coverage_row_id: 'base', label: 'Fixture', type_section_key: 'test', check_ids: ['scope'], approval_status: 'approved', approval_revision: 1 }] };
          return { bytes: jcs(projection), sha256: jcsSha256(projection) };
        },
      },
      outboundFetch: async (url) => {
        const content = studio.get(new URL(url).pathname);
        return { status: content ? 200 : 404, text: async () => JSON.stringify(content ?? {}) };
      },
    });
    try {
      const cookie = await login(delegated, delegate.email);
      const request = (method: 'GET' | 'POST', route: string, headers = idem()) => delegated.inject({
        method, url: `/api/v1${route}`, headers: { cookie, ...headers }, ...(method === 'POST' ? { payload: {} } : {}),
      });
      const delegatedPost = (path: string, payload: object) => delegated.inject({
        method: 'POST', url: `/api/v1${path}`, headers: { cookie, ...idem() }, payload,
      });
      expect((await request('GET', '/users')).statusCode).toBe(403);
      expect((await delegatedPost('/projects', createOrdinary)).json().error).toBe('STUDIO_TEMPLATE_NOT_QUALIFIED');
      expect((await delegatedPost('/projects', { name: 'Wrong scope', review_only: { ...reviewOnly, sme_user_ids: [randomUUID()] } })).statusCode).toBe(403);
      expect((await delegatedPost('/projects', { name: 'Explicit legacy refusal', templateId: randomUUID() })).statusCode).toBe(403);
      const project = await delegatedPost('/projects', { name: 'Allowed Values fixture', review_only: reviewOnly });
      expect(project.statusCode, project.body).toBe(201);
      expect(project.json()).toMatchObject({ id: projectId, ownerId: delegate.id, benchmark_binding: { state: 'review_only' },
        approval_provenance: { actor_kind: 'delegated_automation', delegated_by: owner.id, scope: 'authoring.project.create' } });
      expect((await delegatedPost('/projects', { name: 'Duplicate reservation', review_only: reviewOnly })).json().error).toBe('DELEGATED_PILOT_PROJECT_EXISTS');
      expect((await staff('POST', `/projects/${projectId}/setup/imports`, { values: {} })).statusCode).toBe(201);
      const policyPath = `/projects/${projectId}/policy/library-exports/source-link`;
      expect((await delegatedPost(policyPath, { ...policySource, export_sha256: '0'.repeat(64) })).statusCode).toBe(403);
      await db.project.update({ where: { id: other.json().id }, data: { testOnly: true } });
      const testSourceRejected = await delegatedPost(policyPath, policySource);
      expect(testSourceRejected.statusCode, testSourceRejected.body).toBe(409);
      expect(await db.policyLibraryExport.count({ where: { projectId } })).toBe(0);
      await db.project.update({ where: { id: other.json().id }, data: { testOnly: false } });
      const published = await delegatedPost(policyPath, policySource);
      expect(published.statusCode, published.body).toBe(201);
      expect(published.json()).toMatchObject({ state: 'published', derived_from: policySource,
        approval_provenance: { actor_kind: 'delegated_automation', delegated_by: owner.id, scope: 'authoring.policy.source_publish' } });
      const policySha = published.json().sha256;
      const policyRow = await db.policyLibraryExport.findFirstOrThrow({ where: { projectId, bytesSha256: policySha } });
      expect(JSON.parse(policyRow.bytes).rules).toEqual(publishedBody.rules);
      const task = await db.taskInstance.findFirstOrThrow({ where: { projectId } });
      const taskDraft = { task_id: task.id, expected_revision: task.revision, bundle_sha256: ref.bundle_sha256, ...sourcedDraft };
      const draftPath = `/api/v1/projects/${projectId}/automation-task-drafts`;
      const altered = { ...taskDraft, output: { ...taskDraft.output, scenario: 'Changed without approved source' } };
      expect((await delegated.inject({ method: 'POST', url: draftPath, headers: { cookie, ...idem() }, payload: altered })).statusCode).toBe(403);
      const saved = await delegated.inject({ method: 'POST', url: draftPath, headers: { cookie, ...idem() }, payload: taskDraft });
      expect(saved.statusCode, saved.body).toBe(201);
      expect(saved.json()).toMatchObject({
        task_id: task.id, actor_id: delegate.id, bundle_sha256: ref.bundle_sha256, revision: task.revision + 1,
        output_sha256: jcsSha256(taskDraft.output), sources: taskDraft.sources,
        approval_provenance: { actor_kind: 'delegated_automation', delegated_by: owner.id, scope: 'authoring.task_draft.save' },
      });
      const staged = await db.taskInstance.findUniqueOrThrow({ where: { id: task.id } });
      expect(staged.status).toBe('ASSIGNED');
      expect(staged.output).toEqual(taskDraft.output);
      expect(staged.drafting).not.toHaveProperty('consent');
      expect(await db.taskSubmission.count({ where: { taskInstanceId: task.id } })).toBe(0);
      expect(await db.benchmarkSmeSignoff.count({ where: { taskId: task.id } })).toBe(0);
      expect((await delegated.inject({ method: 'GET', url: draftPath, headers: { cookie } })).json().items).toMatchObject([saved.json()]);
      expect((await delegated.inject({ method: 'POST', url: draftPath, headers: { cookie, ...idem() }, payload: taskDraft })).json().error).toBe('STALE_REVISION');
      const signPath = `${draftPath}/${task.id}/signoffs`;
      const signBody = { expected_revision: staged.revision, bundle_sha256: ref.bundle_sha256, output_sha256: saved.json().output_sha256 };
      const sign = (headers = idem()) => delegated.inject({ method: 'POST', url: signPath, headers: { cookie, ...headers }, payload: signBody });
      expect((await sign()).json().error).toBe('STUDIO_COMPILE_BLOCKED');
      expect(await db.benchmarkDelegatedTaskEvidence.count({ where: { taskId: task.id } })).toBe(0);
      coverageAvailable = true;
      const signKey = idem();
      const signed = await sign(signKey);
      expect(signed.statusCode, signed.body).toBe(201);
      expect(signed.json().procedure).toMatchObject({
        signer_role: 'delegated_automation', scope: 'procedure', actor_id: delegate.id,
        project_id: projectId, task_id: task.id, submission_version: staged.revision, bundle_sha256: ref.bundle_sha256,
        approval_provenance: { actor_kind: 'delegated_automation', delegated_by: owner.id, scope: 'authoring.sme.signoff' },
      });
      expect(signed.json().coverage_attestation).toMatchObject({ signer_role: 'delegated_automation', scope: 'coverage_attestation' });
      expect((await sign(signKey)).json()).toEqual(signed.json());
      expect(await db.taskSubmission.count({ where: { taskInstanceId: task.id } })).toBe(0);
      expect(await db.benchmarkSmeSignoff.count({ where: { taskId: task.id } })).toBe(0);
      const proofRead = await app.inject({
        method: 'GET', url: `/api/v1/integrations/studio/signoffs?scope=procedure&bundle_sha256=${ref.bundle_sha256}&project_id=${projectId}`,
        headers: { authorization: `Bearer ${anvilKey}` },
      });
      expect(proofRead.statusCode, proofRead.body).toBe(200);
      expect(proofRead.json()).toEqual(signed.json().procedure);
      expect(proofRead.headers['x-signoff-sha256']).toBe(proofRead.json().sha256);
      const evidenceRow = await db.benchmarkDelegatedTaskEvidence.findFirstOrThrow({ where: { taskId: task.id } });
      await expect(db.benchmarkDelegatedTaskEvidence.delete({ where: { id: evidenceRow.id } })).rejects.toThrow(/append.only/i);
      expect((await delegated.inject({
        method: 'POST', url: draftPath, headers: { cookie, ...idem() }, payload: { ...taskDraft, expected_revision: staged.revision },
      })).json().error).toBe('DELEGATED_PILOT_DRAFT_READ_ONLY');

      expect((await request('POST', `/projects/${other.json().id}/setup/values/1/approve`)).statusCode).toBe(403);
      expect((await request('POST', `/projects/${projectId}/setup/values/1/approve`)).json().error).toBe('VALUES_UNMAPPED');
      expect((await delegatedPost(`/projects/${projectId}/setup/imports`, { ...valuesInput, sources: [] })).statusCode).toBe(403);
      expect((await delegatedPost(`/projects/${other.json().id}/setup/imports`, valuesInput)).statusCode).toBe(403);
      const created = await delegatedPost(`/projects/${projectId}/setup/imports`, valuesInput);
      expect(created.statusCode, created.body).toBe(201);
      expect(created.json().approval_provenance).toMatchObject({ scope: 'authoring.project_values.import', delegated_by: owner.id });
      const once = idem();
      const approved = await request('POST', `/projects/${projectId}/setup/values/2/approve`, once);
      expect(approved.statusCode, approved.body).toBe(200);
      expect(approved.json()).toMatchObject({
        approved_by: delegate.id, state: 'approved', sha256: created.json().sha256,
        approval_provenance: { actor_kind: 'delegated_automation', delegated_by: owner.id, grant_id: 'A-116', scope: 'authoring.project_values.approve' },
      });
      expect((await request('POST', `/projects/${projectId}/setup/values/2/approve`, once)).json()).toEqual(approved.json());
      expect((await staff('GET', `/projects/${projectId}`)).json().values).toEqual(approved.json());
      const upstream = await app.inject({
        method: 'GET', url: `/api/v1/integrations/studio/policy-libraries/${projectId}/revisions/2`,
        headers: { authorization: `Bearer ${anvilKey}` },
      });
      expect(upstream.headers['x-policy-library-sha256']).toBe(created.json().sha256);
      expect(upstream.json()).toMatchObject({ approval_provenance: approved.json().approval_provenance, bundle_sha256: ref.bundle_sha256 });
      const record = await db.auditEvent.findFirstOrThrow({ where: { clientId, action: 'project_values.approved', actorId: delegate.id } });
      expect(record.after).toMatchObject({ projectId, bundle_sha256: ref.bundle_sha256, approval_provenance: approved.json().approval_provenance });
      const registered = await anvil('POST', '/proposals', ref);
      expect(registered.statusCode, registered.body).toBe(201);
      const { template_id, version } = registered.json().data;
      expect((await anvil('POST', '/qualifications', {
        template_id, version, template_version_hash: template.sha256, status: 'QUALIFIED', receipt_id: 'delegated-fixture', receipt: {},
      })).statusCode).toBe(201);
      const ordinary = await delegatedPost('/projects', createOrdinary);
      expect(ordinary.statusCode, ordinary.body).toBe(201);
      expect(ordinary.json()).toMatchObject({ id: targetId, ownerId: delegate.id, benchmark_binding: { state: 'qualified' } });
      const datasetBody = { label: 'Synthetic release fixture' };
      const dataset = { alias: 'delegated-fixture', version: 1, sha256: jcsSha256(datasetBody) };
      await db.studioDatasetVersion.create({ data: {
        clientId, ...dataset, envelope: { id: dataset.alias, version: String(dataset.version), sha256: dataset.sha256, body: datasetBody },
      } });
      const releaseSha = '9'.repeat(64);
      const path = `/api/v1/releases/${releaseSha}/dataset-ref`;
      const release = {
        release_sha256: releaseSha, bundle_sha256: ref.bundle_sha256,
        template_revision: { revision_id: randomUUID(), template_key: template.key, spec_sha256: template.sha256 }, dataset,
      };
      const setRelease = (body: object) => studio.set(path, { ...body, canonical_digest: jcsSha256(body) });
      const attach = (target = targetId, source = projectId) => delegated.inject({
        method: 'POST', url: `/api/v1/projects/${target}/delegated-review-reference`, headers: { cookie, ...idem() },
        payload: { review_project_id: source, evidence_id: evidenceRow.id, release_sha256: releaseSha, bundle_sha256: ref.bundle_sha256 },
      });
      setRelease(release);
      expect((await attach()).json().error).toBe('DELEGATED_REVIEW_RELEASE_PROOF_REQUIRED');
      expect((await attach(projectId)).json().error).toBe('DELEGATED_REVIEW_PROJECT_MISMATCH');
      expect((await attach(targetId, other.json().id)).statusCode).toBe(403);
      const review = {
        review_project_id: projectId, evidence_id: evidenceRow.id, task_id: task.id, task_revision: staged.revision,
        authored_sha256: jcsSha256(taskDraft.output), coverage_rows_sha256: signed.json().procedure.coverage_rows_sha256,
        procedure_sha256: evidenceRow.procedureSha256, coverage_attestation_sha256: evidenceRow.coverageSha256,
        values: { revision: 2, sha256: created.json().sha256 },
        policy_library: { revision: 1, sha256: policySha },
      };
      setRelease({ ...release, review_reference: { ...review, coverage_attestation_sha256: '0'.repeat(64) } });
      expect((await attach()).json().error).toBe('DELEGATED_REVIEW_PIN_MISMATCH');
      expect(await db.benchmarkDelegatedReviewReference.count()).toBe(0);
      setRelease({ ...release, review_reference: review });
      const attached = await attach();
      expect(attached.statusCode, attached.body).toBe(201);
      expect((await attach()).json()).toEqual(attached.json());
      const digest = attached.json().sha256;
      const readPath = `/api/v1/integrations/rl-gym/delegated-review-references/${digest}`;
      expect((await delegated.inject({ method: 'GET', url: readPath })).statusCode).toBe(401);
      const readBack = () => delegated.inject({ method: 'GET', url: readPath, headers: { authorization: `Bearer ${anvilKey}` } });
      const retrieved = await readBack();
      expect(retrieved.statusCode, retrieved.body).toBe(200);
      expect(retrieved.headers['x-adi-content-sha256']).toBe(digest);
      expect(retrieved.body).toBe(jcs(retrieved.json()));
      expect(jcsSha256(retrieved.json())).toBe(digest);
      expect(retrieved.json()).toMatchObject({
        project_id: targetId, review_project_id: projectId, release_sha256: releaseSha,
        evidence: { id: evidenceRow.id, task_id: task.id, revision: staged.revision, coverage_rows: ['base'] },
        case_selector: { coverage_rows: ['base'], dataset },
        actor_task: { title: taskDraft.output.title, assignment: taskDraft.output.scenario },
        values: { revision: 2, sha256: created.json().sha256, approval_provenance: approved.json().approval_provenance },
      });
      expect(retrieved.json().evidence).not.toHaveProperty('authored');
      expect(await db.taskSubmission.count({ where: { taskInstanceId: task.id } })).toBe(0);
      expect(await db.approvedTaskRecord.count({ where: { projectId: targetId } })).toBe(0);
      expect((await staff('GET', `/projects/${projectId}`)).json().benchmark_binding.state).toBe('review_only');
      expect((await staff('POST', `/projects/${projectId}/setup/move`, { review_only: { ...reviewOnly, reason: 'New review scope' } })).json().error).toBe('DELEGATED_REVIEW_SOURCE_FROZEN');
      const stage = () => delegatedPost(`/projects/${targetId}/rlgym-exports`, {});
      expect((await stage()).json().error).toBe('NOT_EXPORTABLE');
      expect((await delegatedPost(`/projects/${projectId}/rlgym-exports`, {})).statusCode).toBe(409);
      const activate = () => delegatedPost(`/projects/${targetId}/activate-benchmark`, { reference_sha256: digest });
      expect((await activate()).json().error).toBe('DELEGATED_TARGET_POLICY_REQUIRED');
      const policyExport = `/projects/${targetId}/policy/library-exports/source-link`;
      expect((await delegatedPost(policyExport, policySource)).json().error).toBe('DELEGATED_REVIEW_POLICY_REQUIRED');
      const copied = await delegatedPost(policyExport, { source_project_id: projectId, revision: 1, export_sha256: policySha });
      expect(copied.statusCode, copied.body).toBe(201);
      expect(copied.json()).toMatchObject({ state: 'published', derived_from: { source_project_id: projectId, export_sha256: policySha } });
      setRelease(release);
      expect((await activate()).json().error).toBe('DELEGATED_REVIEW_RELEASE_PROOF_REQUIRED');
      setRelease({ ...release, review_reference: { ...review, values: { ...review.values, sha256: '0'.repeat(64) } } });
      expect((await activate()).json().error).toBe('DELEGATED_REVIEW_PIN_MISMATCH');
      setRelease({ ...release, review_reference: { ...review, procedure_sha256: '0'.repeat(64) } });
      expect((await activate()).json().error).toBe('DELEGATED_REVIEW_PIN_MISMATCH');
      expect((await db.project.findUniqueOrThrow({ where: { id: targetId } })).status).toBe('DRAFT');
      setRelease({ ...release, review_reference: review });
      expect((await delegatedPost(`/projects/${projectId}/activate-benchmark`, { reference_sha256: digest })).statusCode).toBe(409);
      expect((await staff('POST', `/projects/${targetId}/submit`, {})).json().error).toBe('PROJECT_INCOMPLETE');
      const activated = await activate();
      expect(activated.statusCode, activated.body).toBe(200);
      expect(activated.json()).toMatchObject({ status: 'ACTIVE', reference_sha256: digest,
        approval_provenance: { actor_kind: 'delegated_automation', scope: 'authoring.benchmark_project.activate' } });
      expect(await db.project.findUniqueOrThrow({ where: { id: targetId } })).toMatchObject({
        status: 'ACTIVE', jobDescriptionId: null, reviewerJobDescriptionId: null, jdSnapshotId: null,
        startDate: null, endDate: null, requiredWorkers: null,
      });
      expect(await db.jobDescription.count({ where: { projectId: targetId } })).toBe(0);
      expect(await db.projectDemographicFilter.count({ where: { projectId: targetId } })).toBe(0);
      const exported = await stage();
      expect(exported.statusCode, exported.body).toBe(201);
      expect(exported.json()).toMatchObject({ state: 'ready_for_pull', tasks: 1 });
      expect((await request('GET', `/projects/${targetId}/rlgym-export`)).json()).toMatchObject({
        canExport: true, exported: false, independent_sme_review: 'pending', v3: { state: 'ready_for_pull' },
        approval_provenance: { actor_kind: 'delegated_automation' },
      });
      const readExportPath = `/api/v1/integrations/anvil/exports/projects/${targetId}/${exported.json().export_sha256}`;
      const fetchExport = () => delegated.inject({ method: 'GET', url: readExportPath, headers: { authorization: `Bearer ${anvilKey}` } });
      const packageRead = await fetchExport();
      expect(packageRead.statusCode, packageRead.body).toBe(200);
      expect(packageRead.json()).toEqual({
        schema_version: 'adi.forge.delegated-project-export.v1', project_id: targetId,
        delegated_review_reference_sha256: digest, workspace: 'delegated-fixture',
      });
      expect(packageRead.headers['x-adi-content-sha256']).toBe(jcsSha256(packageRead.json()));
      expect(await db.benchmarkV3ExportReceipt.count()).toBe(0);

      const row = await db.benchmarkDelegatedReviewReference.findUniqueOrThrow({ where: { sha256: digest } });
      await expect(db.benchmarkDelegatedReviewReference.delete({ where: { id: row.id } })).rejects.toThrow(/append.only/i);
      setRelease({ ...release, review_reference: { ...review, authored_sha256: '0'.repeat(64) } });
      expect((await readBack()).json().error).toBe('DELEGATED_REVIEW_PIN_MISMATCH');
      expect((await fetchExport()).json().error).toBe('DELEGATED_REVIEW_PIN_MISMATCH');
      await db.user.update({ where: { id: owner.id }, data: { status: 'DISABLED' } });
      expect((await request('POST', `/projects/${projectId}/setup/values/2/approve`, once)).statusCode).toBe(403);
    } finally {
      await delegated.close();
    }
  });

  it('REQ-I5 REQ-R2 opens a review-only project before qualification and blocks export without sign-off', async () => {
    const { ref, template } = releaseFixture();
    const sme = await db.smeUser.create({ data: { clientId, displayName: 'Synthetic SME' } });
    const candidate = await db.candidate.create({ data: { clientId, smeUserId: sme.id, specialties: [], jurisdictions: [], skills: [] } });
    const staff = (method: 'GET' | 'POST', path: string, payload?: object) =>
      app.inject({ method, url: `/api/v1${path}`, headers: { cookie: admin, ...idem() }, ...(payload ? { payload } : {}) });
    const invalid = await staff('POST', '/projects', { name: 'Invalid scope', review_only: { ...ref, sme_user_ids: [randomUUID()], reason: 'Review fixture.' } });
    expect(invalid.json().error).toBe('REVIEW_ONLY_SME_SCOPE_INVALID');
    const created = await staff('POST', '/projects', { name: 'Review only', review_only: { ...ref, sme_user_ids: [sme.id], reason: 'Approve the fixture SME scope.' } });
    expect(created.statusCode, created.body).toBe(201);
    const p = created.json();
    expect(p.benchmark_binding).toMatchObject({ state: 'review_only', bundle_sha256: ref.bundle_sha256 });
    const task = await db.taskInstance.findFirstOrThrow({ where: { projectId: p.id } });
    expect(task.assignedToId).toBe(candidate.id);
    expect(await db.templateProposal.count({ where: { templateId: p.templateId } })).toBe(0);
    expect((await staff('POST', `/projects/${p.id}/submit`, {})).json().error).toBe('STUDIO_REVIEW_ONLY');
    const refused = await staff('POST', `/projects/${p.id}/rlgym-exports`, {});
    expect(refused.json()).toMatchObject({ error: 'NOT_EXPORTABLE', message: expect.stringContaining('restricted to SME review') });

    const registered = await anvil('POST', '/proposals', ref);
    expect(registered.statusCode, registered.body).toBe(201);
    expect(registered.json().data.template_version_id).toBe(p.templateId);
    const { template_id, version } = registered.json().data;
    const qualified = await anvil('POST', '/qualifications', {
      template_id, version, template_version_hash: template.sha256,
      status: 'QUALIFIED', receipt_id: 'no-signoff-qualification', receipt: {},
    });
    expect(qualified.statusCode, qualified.body).toBe(201);
    const current = await staff('GET', `/projects/${p.id}`);
    expect(current.json().benchmark_binding.state).toBe('review_only');
    const history = await staff('GET', `/projects/${p.id}/setup/review-bindings`);
    expect(history.json().items).toMatchObject([{
      state: 'review_only', bundle_sha256: ref.bundle_sha256, approved_sme_ids: [sme.id], reason: 'Approve the fixture SME scope.',
    }]);
  });

  it('an ANVIL key expires (default 30 days); other keys, sessions, expired and revoked keys are refused', async () => {
    const row = await db.apiClient.findFirstOrThrow({ where: { kind: 'ANVIL' } });
    expect(row.expiresAt!.getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000);
    expect((await anvil('GET', '/contracts')).statusCode).toBe(200);
    const pm = await login(app, (await createUser(clientId, ['PM'])).email);
    expect((await app.inject({ method: 'GET', url: '/api/v1/integrations/anvil/templates/contracts', headers: { cookie: pm } })).statusCode).toBe(403);
    const rl = (await app.inject({ method: 'POST', url: '/api/v1/api-clients', headers: { cookie: admin, ...idem() }, payload: { name: 'RL', kind: 'RL_GYM' } })).json().key;
    expect((await anvil('GET', '/contracts', undefined, rl)).statusCode).toBe(403);
    await db.apiClient.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await anvil('GET', '/contracts')).statusCode).toBe(401);
    await db.apiClient.update({ where: { id: row.id }, data: { expiresAt: null } });
    expect((await app.inject({ method: 'POST', url: `/api/v1/api-clients/${row.id}/revoke`, headers: { cookie: admin, ...idem() } })).statusCode).toBe(200);
    expect((await anvil('GET', '/contracts')).statusCode).toBe(401);
  });

  it('owner, 11 Nov (Anvil Q7): an ANVIL key never outlives the pilot bound and stops when its issuing Admin loses access', async () => {
    const issue = (a: FastifyInstance, hours?: number) => a.inject({ method: 'POST', url: '/api/v1/api-clients', headers: { cookie: admin, ...idem() }, payload: { name: 'Anvil QA 2', kind: 'ANVIL', ...(hours ? { expiresInHours: hours } : {}) } });
    // Asking for 90 days is cut to the bound.
    const long = await issue(app, 2160);
    expect(long.statusCode).toBe(201);
    expect(new Date(long.json().expiresAt).getTime()).toBe(BOUND.getTime());
    const row = await db.apiClient.findUniqueOrThrow({ where: { id: long.json().id } });
    const issuer = await db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } });
    expect(row.issuedById).toBe(issuer.id);
    // No bound configured, or a bound already passed: no Anvil key is issued (other kinds still are).
    for (const cfg of [{}, { ANVIL_CREDENTIAL_NOT_AFTER: new Date(Date.now() - 1000).toISOString() }] as Record<string, string>[]) {
      const other = await buildApp({ config: testConfig(cfg), db, pingRedis: async () => true, selectionGate: stubSelectionGate });
      const r = await issue(other);
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toBe('ANVIL_CREDENTIAL_BOUND');
      expect((await other.inject({ method: 'POST', url: '/api/v1/api-clients', headers: { cookie: admin, ...idem() }, payload: { name: 'RL', kind: 'RL_GYM' } })).statusCode).toBe(201);
      await other.close();
    }
    // The issuing Admin loses the Admin role, then is disabled: the key is refused on every call; restored, it works.
    expect((await anvil('GET', '/contracts')).statusCode).toBe(200);
    await db.user.update({ where: { id: issuer.id }, data: { roles: ['PM'] } });
    expect((await anvil('GET', '/contracts')).statusCode).toBe(401);
    await db.user.update({ where: { id: issuer.id }, data: { roles: ['ADMIN'], status: 'DISABLED' } });
    expect((await anvil('GET', '/contracts')).statusCode).toBe(401);
    await db.user.update({ where: { id: issuer.id }, data: { status: 'ACTIVE' } });
    expect((await anvil('GET', '/contracts')).statusCode).toBe(200);
    // A key with no recorded issuer (issued before this rule) is refused.
    await db.apiClient.updateMany({ where: { kind: 'ANVIL' }, data: { issuedById: null } });
    expect((await anvil('GET', '/contracts')).statusCode).toBe(401);
  });

  it('contracts list the schemas, limits and codes; paid calls are off', async () => {
    const c = (await anvil('GET', '/contracts')).json();
    expect(c.data).toMatchObject({ template_spec_schema_versions: ['praxis.anvil.template-spec.v1', 'praxis.template_spec.v1-proposed'], pack_schema_version: 'praxis.golden_pack.v1', paid_calls: false });
    expect(c.data.error_codes).toContain('TP_TOOL_SCHEMA_MISSING');
    expect(c.meta.request_id).toBeTruthy();
  });

  it('validate: authorable proposal with staffing counts; an incomplete one gets every Anvil fix; nothing is stored', async () => {
    const ok = await anvil('POST', '/validate', spec());
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().data).toMatchObject({ valid: true, status: 'template_authorable', errors: [], paid_calls: false });
    expect(ok.json().data.praxis_requirements[0]).toMatchObject({ code: 'PR_RECRUITMENT_NEEDED', counts: { eligibleAuthors: 0 } });

    const bad = spec({ withTemplate: false });
    bad.skills.reviewing.mandatory = [];
    bad.execution.tools = bad.execution.tools.slice(1);
    bad.execution.evaluatorKinds = [];
    const r = await anvil('POST', '/validate', bad);
    expect(r.statusCode).toBe(422);
    const codes = r.json().data.errors.map((e: { code: string }) => e.code);
    expect(codes).toEqual(expect.arrayContaining(['TP_SKILLS_MISSING', 'TP_TOOL_SCHEMA_MISSING', 'TP_EVALUATOR_KIND_UNKNOWN', 'TP_TEMPLATE_MISSING']));
    expect(r.json().data.errors.every((e: { owner: string; fix: string; pointer: string }) => e.owner === 'anvil' && e.fix && e.pointer)).toBe(true);
    expect(await db.templateProposal.count()).toBe(0);
    expect(await db.uploadedProfile.count()).toBe(0);
  });

  it('proposal -> draft (idempotent) -> Admin publishes -> Anvil qualifies the exact hash -> Anvil-ready; revocation is a new row', async () => {
    const body = spec();
    const key = { 'idempotency-key': `anvil-${randomUUID()}` };
    const p = await anvil('POST', '/proposals', body, anvilKey, key);
    expect(p.statusCode, p.body).toBe(201);
    const d = p.json().data;
    expect(d).toMatchObject({ status: 'draft_created', template_version: 1, profile_id: body.pack.profile.profileId });
    // Same key, same body: replayed, nothing duplicated. Same key, different body: refused.
    expect((await anvil('POST', '/proposals', body, anvilKey, key)).json().data.proposal_id).toBe(d.proposal_id);
    expect((await anvil('POST', '/proposals', { ...body, requirement: { id: 'REQ-OTHER' } }, anvilKey, key)).statusCode).toBe(409);
    expect(await db.templateProposal.count()).toBe(1);

    const draft = await db.template.findUniqueOrThrow({ where: { id: d.template_id } });
    expect(draft).toMatchObject({ status: 'DRAFT', profileId: body.pack.profile.profileId, skills: ['KYC', 'CIP'] });
    expect((draft.anvilSpec as { requirement: { id: string } }).requirement.id).toBe('REQ-2026-041');
    expect((await anvil('GET', `/proposals/${d.proposal_id}`)).json().data).toMatchObject({ status: 'draft_created', template_version_hash: null });
    expect((await app.inject({ method: 'GET', url: `/api/v1/templates/${draft.id}/anvil`, headers: { cookie: admin } })).json()).toMatchObject({ proposedByAnvil: true, qualification: 'none', anvilReady: false, requirementId: 'REQ-2026-041' });

    // Nothing goes live from the API: the Praxis Admin publishes.
    expect((await app.inject({ method: 'POST', url: `/api/v1/templates/${draft.id}/publish`, headers: { cookie: admin, ...idem() } })).statusCode).toBe(200);
    const status = (await anvil('GET', `/proposals/${d.proposal_id}`)).json().data;
    expect(status.status).toBe('published');
    const hash = status.template_version_hash as string;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);

    const receipt = { anvil_revision: 'test', profile: 'praxis-authored-v1', checks: 12 };
    expect((await anvil('POST', '/qualifications', { template_id: draft.id, template_version_hash: '0'.repeat(64), status: 'QUALIFIED', receipt_id: 'RCPT-1', receipt })).statusCode).toBe(409);
    const q = await anvil('POST', '/qualifications', { template_id: draft.id, template_version_hash: hash, status: 'QUALIFIED', receipt_id: 'RCPT-1', receipt });
    expect(q.statusCode, q.body).toBe(201);
    expect((await app.inject({ method: 'GET', url: `/api/v1/templates/${draft.id}/anvil`, headers: { cookie: admin } })).json()).toMatchObject({ qualification: 'qualified', anvilReady: true, receiptId: 'RCPT-1', versionHash: hash });

    expect((await anvil('POST', '/qualifications', { template_id: draft.id, template_version_hash: hash, status: 'REVOKED', receipt_id: 'RCPT-1-REVOKE', receipt })).statusCode).toBe(201);
    expect((await app.inject({ method: 'GET', url: `/api/v1/templates/${draft.id}/anvil`, headers: { cookie: admin } })).json()).toMatchObject({ qualification: 'revoked', anvilReady: false });
    await expect(db.$executeRawUnsafe(`UPDATE "TemplateQualification" SET status = 'QUALIFIED'`)).rejects.toThrow();
    expect(await db.auditEvent.count({ where: { action: { in: ['template_proposal.received', 'template.anvil_qualified', 'template.anvil_qualification_revoked'] } } })).toBe(3);
  });

  it('a change to an existing workflow becomes its next version; a second open draft is refused', async () => {
    const first = spec();
    const p1 = (await anvil('POST', '/proposals', first)).json().data;
    await app.inject({ method: 'POST', url: `/api/v1/templates/${p1.template_id}/publish`, headers: { cookie: admin, ...idem() } });
    const change = spec({ workflow: first.pack.profile.catalogWorkflowName, withTemplate: false });
    const p2 = await anvil('POST', '/proposals', change);
    expect(p2.statusCode, p2.body).toBe(201);
    expect(p2.json().data).toMatchObject({ template_version: 2, status: 'draft_created' });
    const again = await anvil('POST', '/proposals', spec({ workflow: first.pack.profile.catalogWorkflowName, withTemplate: false }));
    expect(again.statusCode).toBe(409);
    expect(again.json().error ?? again.json().code).toBeTruthy();
  });

  it('tasks on an Anvil-proposed template use only its evaluator kinds and described tools', () => {
    const anvilSpec = { execution: { evaluatorKinds: ['run_evidence'], tools: [{ name: 'identity.check' }] } };
    const anchors = { passCondition: 'Names both parties.', partialCredit: 'Names one party.', failCondition: 'Names neither.' };
    const good = { sections: { S7: { criteria: [{ id: 'C01', evaluatorKind: 'run_evidence', weight: 60.5, ...anchors }, { id: 'C02', evaluatorKind: 'run_evidence', weight: 39.5, ...anchors }] }, S3: { recordedResponses: [{ id: 'R1', tool: 'identity.check' }] } } };
    expect(anvilSpecChecks(anvilSpec, good).every((c) => c.ok)).toBe(true);
    const bad = { sections: { S7: { criteria: [{ id: 'C01' }, { id: 'C02', evaluatorKind: 'llm_judge' }] }, S3: { recordedResponses: [{ id: 'R1', tool: 'funds.transfer' }] } } };
    const r = anvilSpecChecks(anvilSpec, bad);
    expect(r.find((c) => c.id === 'anvil.evaluator-kinds')).toMatchObject({ ok: false, message: expect.stringContaining('C01, C02') });
    expect(r.find((c) => c.id === 'anvil.tools')).toMatchObject({ ok: false, message: expect.stringContaining('R1 (funds.transfer)') });
  });

  it('owner, 11 Nov (Anvil Q4): weights above 0 with at most two decimals total exactly 100; every criterion states 5, 2 and 0', () => {
    const anvilSpec = { execution: { evaluatorKinds: ['run_evidence'], tools: [] } };
    const a = { evaluatorKind: 'run_evidence', passCondition: 'Full.', partialCredit: 'Partial.', failCondition: 'Fail.' };
    const check = (criteria: object[], id: string) => anvilSpecChecks(anvilSpec, { sections: { S7: { criteria } } }).find((c) => c.id === id)!;
    expect(check([{ id: 'C01', weight: 100, ...a }], 'anvil.criteria-weights').ok).toBe(true);
    expect(check([{ id: 'C01', weight: 100, ...a }, { id: 'C02', weight: 0, ...a }], 'anvil.criteria-weights')).toMatchObject({ ok: false, message: expect.stringContaining('C02') });
    expect(check([{ id: 'C01', weight: 33.333, ...a }, { id: 'C02', weight: 66.667, ...a }], 'anvil.criteria-weights')).toMatchObject({ ok: false, message: expect.stringContaining('C01, C02') });
    expect(check([{ id: 'C01', weight: 99.99, ...a }], 'anvil.criteria-weights')).toMatchObject({ ok: false, message: 'Weights must total exactly 100 (now 99.99)' });
    expect(check([], 'anvil.criteria-weights').ok).toBe(false);
    expect(check([{ id: 'C01', weight: 100, ...a, failCondition: ' ' }, { id: 'C02', weight: 0.01, passCondition: 'Full.' }], 'anvil.criteria-anchors')).toMatchObject({ ok: false, message: expect.stringContaining('C01, C02') });
    expect(check([{ id: 'C01', weight: 100, ...a }], 'anvil.criteria-anchors').ok).toBe(true);
  });
});
