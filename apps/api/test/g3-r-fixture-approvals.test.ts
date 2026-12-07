import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { jcs, jcsSha256 } from '../src/anvil/jcs';
import { buildApp } from '../src/app';
import { sha256 } from '../src/lib/crypto';
import { createClient, createUser, db, resetDb, testConfig } from './helpers';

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
  const projectId = randomUUID();
  const policy = { export: { project_id: projectId, library_revision: 1 }, rules: [{ rule_id: 'FIXTURE-01' }] };
  const policySha = jcsSha256(policy);
  await db.policyLibraryExport.create({ data: {
    clientId: fixture.id, projectId, revision: 1, exportId: 'fixture-policy', contentSha256: jcsSha256(policy.rules),
    bytes: jcs(policy), bytesSha256: policySha, rules: 1, versions: 1, createdById: fixtureAdmin.id, publishedRole: 'DRAFT',
  } });
  const payload = {
    schema_version: 'adi.forge.g3-r-fixture-approval.v1',
    project_id: projectId, bundle_sha256: 'a'.repeat(64), coverage_rows_sha256: 'b'.repeat(64),
    policy_library: { revision: 1, sha256: policySha },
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
    const policyURL = path.replace('?project_id', '/policy-library?project_id');
    const policyRead = await request(scoped, fixtureKey, policyURL);
    expect(policyRead.statusCode, policyRead.body).toBe(200);
    expect(policyRead.headers['x-adi-content-sha256']).toBe(policySha);
    expect(policyRead.body).toBe(jcs(policy));
    expect((await request(normal, fixtureKey, policyURL)).statusCode).toBe(404);
    await expect(db.benchmarkV3FixtureApproval.delete({ where: { id: row.id } })).rejects.toThrow(/append.only|permission denied/i);
    expect(await db.benchmarkSmeSignoff.count()).toBe(0);
  } finally {
    await Promise.all([scoped.close(), normal.close()]);
  }
});
