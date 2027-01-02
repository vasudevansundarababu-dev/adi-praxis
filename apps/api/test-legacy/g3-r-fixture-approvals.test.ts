import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { expect, it } from 'vitest';
import { jcs, jcsSha256 } from '../src/anvil/jcs';
import { buildApp } from '../src/app';
import { FixtureApproval, FixtureValues, fixtureValuesMatchGaps, fixtureValuesProjection, missingFixtureClauseSources } from '../src/benchmark-v3/fixture-approval';
import { sha256 } from '../src/lib/crypto';
import { fixtureFactCatalog, projectValuesRequirements } from '../src/benchmark-v3/project-values';
import { createClient, createUser, db, resetDb, testConfig } from '../test/helpers';

it('REQ-I5 serves fixture approvals only in the isolated tenant and never creates an SME sign-off', async () => {
  await resetDb();
  const [fixture, other] = await Promise.all([createClient(), createClient()]);
  const [fixtureAdmin, otherAdmin] = await Promise.all([
    createUser(fixture.id, ['ADMIN']), createUser(other.id, ['ADMIN']),
  ]);
  const fixtureKey = `fixture-${randomUUID()}`;
  const otherKey = `fixture-${randomUUID()}`;
  await db.apiClient.createMany({ data: [
    { clientId: fixture.id, name: 'fixture transport', kind: 'ANVIL', keyHash: sha256(fixtureKey), issuedById: fixtureAdmin.id },
    { clientId: other.id, name: 'other test tenant', kind: 'ANVIL', keyHash: sha256(otherKey), issuedById: otherAdmin.id },
  ] });
  const domain = await db.domain.create({ data: { clientId: fixture.id, name: 'Isolated review' } });
  const template = await db.template.create({
    data: { clientId: fixture.id, domainId: domain.id, lineageId: randomUUID(), workflowName: 'Isolated review' },
  });
  const projectId = (await db.project.create({
    data: { clientId: fixture.id, ownerId: fixtureAdmin.id, templateId: template.id, templateVersion: 1, name: 'Isolated review', testOnly: true },
  })).id;
  const bundleSha = 'a'.repeat(64);
  await db.studioTemplateRelease.create({
    data: { clientId: fixture.id, templateId: template.id, studioTemplateVersionId: randomUUID(), templateKey: 'fixture', templateVersion: '1',
      templateSha256: '7'.repeat(64), bundleSha256: bundleSha, metricProtocolSha256: '8'.repeat(64) },
  });
  await db.projectStudioBindingEvent.create({
    data: { clientId: fixture.id, projectId, templateId: template.id, bundleSha256: bundleSha,
      state: 'review_only', smeUserIds: [], reason: 'Local fixture catalogue verification' },
  });
  const values = FixtureValues.parse({
    clause_map: { A: 'FIXTURE-01' }, clause_sources: { A: { sha256: 'd'.repeat(64), locator: 'Fixture SOP line 1' } },
  });
  const valuesSha = jcsSha256(values);
  await db.projectValuesRevision.create({ data: {
    clientId: fixture.id, projectId, templateId: template.id, revision: 1, sha256: valuesSha,
    values: values as Prisma.InputJsonObject, unmapped: ['clause:UNMAPPED'], requirementsSha256: '9'.repeat(64), sources: [], proposerId: fixtureAdmin.id, proposedBy: 'admin',
  } });
  const policy = { export: { project_id: projectId, library_revision: 1 }, rules: [{ rule_id: 'FIXTURE-01' }] };
  const policySha = jcsSha256(policy);
  await db.policyLibraryExport.create({ data: {
    clientId: fixture.id, projectId, revision: 1, exportId: 'fixture-policy', contentSha256: jcsSha256(policy.rules),
    bytes: jcs(policy), bytesSha256: policySha, rules: 1, versions: 1, createdById: fixtureAdmin.id, publishedRole: 'DRAFT',
  } });
  const supplemental = { export: { project_id: projectId, library_revision: 2 }, rules: [{ rule_id: 'FIXTURE-02' }] };
  const supplementalSha = jcsSha256(supplemental);
  await db.policyLibraryExport.create({ data: {
    clientId: fixture.id, projectId, revision: 2, exportId: 'fixture-supplemental-policy', contentSha256: jcsSha256(supplemental.rules),
    bytes: jcs(supplemental), bytesSha256: supplementalSha, rules: 1, versions: 1, createdById: fixtureAdmin.id, publishedRole: 'DRAFT',
  } });
  const payload = {
    schema_version: 'adi.forge.g3-r-fixture-approval.v1',
    project_id: projectId, bundle_sha256: bundleSha, coverage_rows_sha256: 'b'.repeat(64),
    policy_library: { revision: 1, sha256: policySha },
    project_values: { revision: 1, sha256: valuesSha },
    supplemental_policy_library: { revision: 2, sha256: supplementalSha },
    simulation: { epoch: '2026-12-07', policy_date_source: 'fixture' },
    source_gaps: [{ clause_id: 'UNMAPPED', reason: 'source_gap', dependency_ref: 'pilot.aml-uc1.UNMAPPED' }],
    approvals: ['coverage_approval', 'procedure', 'coverage_attestation'].map((scope) => ({
      scope, approver_kind: 'fixture', role: 'fixture_admin', fixture_approver_id: 'g3-r-fixture-admin',
    })),
  };
  const digest = jcsSha256(payload);
  const row = await db.benchmarkV3FixtureApproval.create({
    data: { clientId: fixture.id, projectId, bundleSha: payload.bundle_sha256, sha256: digest, body: payload },
  });
  const config = testConfig();
  const scoped = await buildApp({ db, config, g3rFixtureTenantId: fixture.id, pingRedis: async () => true });
  const normal = await buildApp({ db, config, pingRedis: async () => true });
  const path = `/api/v1/integrations/studio/g3-r-fixture-approvals/${digest}?project_id=${projectId}`;
  const request = (app: typeof scoped, key: string, url = path, address = '127.0.0.1') => app.inject({
    url, remoteAddress: address, headers: { authorization: `Bearer ${key}` },
  });
  try {
    const read = await request(scoped, fixtureKey);
    expect(read.statusCode, read.body).toBe(200);
    expect(read.headers['x-adi-content-sha256']).toBe(digest);
    expect(read.body).toBe(jcs(payload));
    expect((await request(scoped, otherKey)).statusCode).toBe(404);
    expect((await request(scoped, fixtureKey, path.replace(projectId, randomUUID()))).statusCode).toBe(404);
    expect((await request(scoped, fixtureKey, path, '192.0.2.12')).statusCode).toBe(404);
    expect((await request(normal, fixtureKey)).statusCode).toBe(404);
    const catalogueURL = path.replace('?project_id', '/template-proposal?project_id');
    const catalogue = await request(scoped, fixtureKey, catalogueURL);
    expect(catalogue.statusCode, catalogue.body).toBe(200);
    expect(catalogue.headers['x-adi-content-sha256']).toBe(jcsSha256(catalogue.json()));
    expect(catalogue.json()).toMatchObject({
      publication_status: 'published', qualification: 'fixture_only', approver_kind: 'fixture', project_id: projectId,
      fixture_approval_sha256: digest, proposal_id: row.id, template_id: template.lineageId, template_version_id: template.id,
      bundle_sha256: bundleSha, template_version_hash: '7'.repeat(64), metric_protocol_ref: { sha256: '8'.repeat(64) },
    });
    expect((await request(normal, fixtureKey, catalogueURL)).statusCode).toBe(404);
    expect((await request(scoped, otherKey, catalogueURL)).statusCode).toBe(404);
    expect(await db.templateProposal.count()).toBe(0);
    expect(await db.templateQualification.count()).toBe(0);
    expect((await db.template.findUniqueOrThrow({ where: { id: template.id } })).status).toBe(template.status);
    const policyURL = path.replace('?project_id', '/policy-library?project_id');
    const policyRead = await request(scoped, fixtureKey, policyURL);
    expect(policyRead.statusCode, policyRead.body).toBe(200);
    expect(policyRead.headers['x-adi-content-sha256']).toBe(policySha);
    expect(policyRead.body).toBe(jcs(policy));
    expect((await request(normal, fixtureKey, policyURL)).statusCode).toBe(404);
    const supplementURL = path.replace('?project_id', '/supplemental-policy-library?project_id');
    const supplementalRead = await request(scoped, fixtureKey, supplementURL);
    expect(supplementalRead.statusCode, supplementalRead.body).toBe(200);
    expect(supplementalRead.headers['x-adi-content-sha256']).toBe(supplementalSha);
    expect(supplementalRead.body).toBe(jcs(supplemental));
    expect((await request(normal, fixtureKey, supplementURL)).statusCode).toBe(404);
    const valuesURL = path.replace('?project_id', '/project-values?project_id');
    const valuesRead = await request(scoped, fixtureKey, valuesURL);
    expect(valuesRead.statusCode, valuesRead.body).toBe(200);
    expect(valuesRead.headers['x-adi-content-sha256']).toBe(valuesSha);
    expect(valuesRead.body).toBe(jcs({ schema_version: 'adi.forge.project-values.v1', project_id: projectId,
      bundle_sha256: bundleSha, revision: 1, sha256: valuesSha, values }));
    expect((await request(normal, fixtureKey, valuesURL)).statusCode).toBe(404);
    expect((await request(scoped, otherKey, valuesURL)).statusCode).toBe(404);
    const ordinaryValues = await request(scoped, fixtureKey, `/api/v1/integrations/studio/policy-libraries/${projectId}/revisions/1`);
    expect(ordinaryValues.json()).not.toHaveProperty('values');
    expect(await db.projectValuesApproval.count()).toBe(0);
    const exactFixture = FixtureApproval.parse(payload);
    const localRevision = { revision: 1, sha256: valuesSha, values, release: { bundleSha256: bundleSha } };
    expect(fixtureValuesProjection({ ...exactFixture, source_gaps: undefined }, { ...localRevision, unmapped: ['clause:UNMAPPED'] })).toBeNull();
    expect(fixtureValuesProjection(exactFixture, { ...localRevision, unmapped: ['reviewer_role:UNMAPPED'] })).toBeNull();
    expect(fixtureValuesMatchGaps(['clause:UNMAPPED', 'clause:ANOTHER'], exactFixture.source_gaps)).toBe(false);

    await expect(db.benchmarkV3FixtureApproval.delete({ where: { id: row.id } })).rejects.toThrow(/append.only|permission denied/i);
    expect(await db.benchmarkSmeSignoff.count()).toBe(0);
  } finally {
    await Promise.all([scoped.close(), normal.close()]);
  }
});

it('REQ-R2 rejects clause mappings that lack the pinned policy document source', () => {
  const sha256 = 'c'.repeat(64);
  const library = {
    documents: [{ document_id: 'sop', document_version: 1, sha256 }],
    rules: [{ rule_id: 'P-1', versions: [{ source: { document_id: 'sop', document_version: 1 } }] }],
  };
  const values = FixtureValues.parse({
    clause_map: { correct: 'P-1', bad: 'P-1', unknown: 'P-2', excluded: { status: 'not_applicable', reason: 'Outside case scope' } },
    clause_sources: {
      correct: { sha256, locator: 'Section 1' }, bad: { sha256: 'b'.repeat(64), locator: 'Section 2' }, unknown: { sha256, locator: 'Section 3' },
    },
  });
  expect(missingFixtureClauseSources([library], values)).toEqual(['bad', 'unknown']);
});

it('REQ-R2 pins the fixture fact catalog to the verified Studio bundle and typed requirements', async () => {
  const bundle_sha256 = 'a'.repeat(64);
  const requirements = { clause_ids: [], threshold_keys: [], reviewer_roles: [],
    facts: [{ id: 'customer.age', type: 'number' }, { id: 'case.block_active', type: 'boolean', availability: 'derived' }], unsupported_fact_ids: ['context'] };
  const requirements_sha256 = jcsSha256(requirements);
  const payload = { bundle_sha256, requirements_sha256, requirements };
  const verified = await projectValuesRequirements(async () => payload, bundle_sha256);
  expect(fixtureFactCatalog(verified)).toMatchObject({
    catalog_id: `bundle.${bundle_sha256}.${requirements_sha256}`,
    facts: [
      { id: 'customer_age', type: 'number', availability: 'case_data', source: { studio_fact_id: 'customer.age' } },
      { id: 'case_block_active', type: 'boolean', availability: 'derived', source: { studio_fact_id: 'case.block_active' } },
    ],
  });
  await expect(projectValuesRequirements(async () => ({ ...payload, requirements: {
    ...requirements, facts: [{ id: 'customer.age', type: 'string' }],
  } }), bundle_sha256)).rejects.toMatchObject({ code: 'VALUES_REQUIREMENTS_MISMATCH' });
  expect(() => fixtureFactCatalog({ ...verified, requirements: {
    ...verified.requirements, facts: [{ id: 'customer.age', type: 'number' }, { id: 'customer_age', type: 'number' }],
  } })).toThrow(/unique typed fact list/);
  expect(() => fixtureFactCatalog({ ...verified, requirements: {
    clause_ids: [], threshold_keys: [], reviewer_roles: [],
  } })).toThrow(/did not pin/);
});
