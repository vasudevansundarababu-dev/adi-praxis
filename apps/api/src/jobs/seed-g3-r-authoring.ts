import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve, sep } from 'node:path';
import { z } from 'zod';
import { seed } from '../../prisma/seed';
import { jcsSha256 } from '../anvil/jcs';
import type { FetchLike } from '../anvil/rlgym-client';
import { StudioClient } from '../anvil/studio-client';
import { buildApp } from '../app';
import { FixtureApproval, FixturePolicyIdentity, fixtureApprover } from '../benchmark-v3/fixture-approval';
import { verifiedCoverageProjection } from '../benchmark-v3/coverage-rows';
import { loadConfig } from '../config';
import { createDb } from '../db';
import { sha256 } from '../lib/crypto';
import type { ObjectStorage } from '../candidate/storage';
import { MemoryEmailSender } from '../lib/email';
import { HashingEmbeddingProvider } from '../tasks/embeddings';

const tenant = 'a59a5900-357f-48b9-8b1e-738c4f250001';
const adminEmail = 'g3-r-fixture-operator@example.test';
const smeEmail = 'g3-r-fixture-review-project@example.test';
const fixtureName = 'G3-R-M fixture tenant';
const authoring = 'http://127.0.0.1:18232';
const studioOrigin = 'http://127.0.0.1:18230';
const gymOrigin = 'http://127.0.0.1:18231';
const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Family = z.enum(['aml-uc1', 'aml-uc2', 'aml-uc3', 'aml-uc4', 'kyc-k1', 'kyc-k2', 'kyc-k3', 'kyc-k4']);
const Release = z.object({
  family: Family,
  ref: z.object({
    template_version_id: z.string().uuid(),
    bundle_sha256: Hash,
    metric_protocol_ref: z.object({ sha256: Hash }).strict(),
  }).strict(),
}).strict();
const Source = z.object({
  family: Family,
  project_id: z.string().uuid(),
  path: z.string().min(1),
  sha256: Hash,
}).strict();
const DraftRule = z.object({
  family: Family, project_id: z.string().uuid(), document_version_id: z.string().uuid(), document_sha256: Hash,
  key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/),
  title: z.string().trim().min(1).max(500),
  quote: z.string().trim().min(1).max(4000),
  provenance: z.enum(['verified_sop_quote', 'synthetic_fixture_gap']),
}).strict();
const ReviewedSource = z.object({
  source_project_id: z.string().uuid(), source_name: z.string().min(1),
  revision: z.number().int().positive(), bytes_sha256: Hash, content_sha256: Hash,
  bytes: z.string().min(1), export_id: z.string().min(1),
  rules: z.number().int().positive(), versions: z.number().int().positive(),
  published_by_id: z.string().uuid(), published_role: z.enum(['ADMIN', 'PM']).nullable(), created_at: z.string().datetime(),
}).strict();
const Approval = z.object({
  family: Family,
  project_id: z.string().uuid(),
  bundle_sha256: Hash,
  policy_library: z.object({ revision: z.number().int().positive(), sha256: Hash }).strict(),
  coverage_rows_sha256: Hash,
}).strict();

function argument(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} for the isolated G3-R-M fixture harness.`);
  return value;
}

const outbound: FetchLike = (raw, init) => {
  const { origin } = new URL(raw);
  if (origin !== studioOrigin && origin !== gymOrigin) throw new Error('The A-59 harness may contact only its Studio and Gym loopback ports.');
  return fetch(raw, { ...init, redirect: 'error' });
};

const info = (message: object) => console.log(JSON.stringify(message));

function fixtureStorage(): ObjectStorage {
  const root = '/private/tmp/adi-g3r-authoring-objects';
  const fileFor = (name: string) => {
    const file = resolve(root, name);
    if (!file.startsWith(root + sep)) throw new Error('The object is outside the isolated fixture directory.');
    return file;
  };
  return {
    async put(name, bytes) {
      const file = fileFor(name);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, bytes);
    },
    get: (name) => readFile(fileFor(name)),
    delete: (name) => rm(fileFor(name), { force: true }),
  };
}

async function fixtureCookie(password: string) {
  const session = await fetch(`${authoring}/api/v1/auth/login`, {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: adminEmail, password }),
  });
  const cookie = session.headers.getSetCookie().map((entry) => entry.split(';')[0]).join('; ');
  if (!session.ok || !cookie) throw new Error(`Fixture operator login was refused (${session.status}).`);
  return cookie;
}

async function main() {
  const database = new URL(argument('G3_R_AUTHORING_DATABASE_URL'));
  if (database.protocol !== 'postgresql:' || database.hostname !== '127.0.0.1' || database.pathname !== '/praxis_g3_r_fixture' || !database.port) {
    throw new Error('Use the dedicated loopback praxis_g3_r_fixture PostgreSQL database.');
  }
  const fixturePassword = argument('G3_R_AUTHORING_OPERATOR_PASSWORD');
  const studioInbound = argument('G3_R_AUTHORING_FROM_STUDIO');
  const gymInbound = argument('G3_R_AUTHORING_FROM_GYM');
  const studioKey = argument('G3_R_STUDIO_FROM_AUTHORING');
  const studioActor = argument('G3_R_STUDIO_ACTOR_ID');
  const db = createDb(database.href);
  const [mode, file] = process.argv.slice(2);
  try {
    if (mode === 'serve') {
      await db.client.upsert({ where: { id: tenant }, create: { id: tenant, name: fixtureName }, update: {} });
      const { client, admin } = await seed(db, {
        SEED_CLIENT_NAME: fixtureName, SEED_ADMIN_EMAIL: adminEmail, SEED_ADMIN_PASSWORD: fixturePassword, TASKFLOW_PATH: '/none',
      });
      if (client.id !== tenant || admin.clientId !== tenant) throw new Error('The fixture-only operator belongs to a different tenant.');
      for (const [name, value] of [['G3-R-M Studio service', studioInbound], ['G3-R-M Gym service', gymInbound]]) {
        const keyHash = sha256(value!);
        await db.apiClient.upsert({
          where: { keyHash },
          create: { clientId: tenant, name: name!, kind: 'ANVIL', keyHash, issuedById: admin.id, expiresAt: new Date(Date.now() + 86_400_000) },
          update: {},
        });
      }
      const existing = await db.smeUser.findFirst({ where: { clientId: tenant, contactEmail: smeEmail } });
      const sme = existing ?? await db.smeUser.create({
        data: { clientId: tenant, contactEmail: smeEmail, displayName: 'G3-R-M fixture review project assignee', accountStatus: 'ACTIVE' },
      });
      await db.candidate.upsert({ where: { smeUserId: sme.id }, create: { clientId: tenant, smeUserId: sme.id, country: 'US' }, update: {} });
      const app = await buildApp({
        config: loadConfig({
          NODE_ENV: 'test', APP_ENV: 'local', DATABASE_URL: database.href, REDIS_URL: 'redis://127.0.0.1:1',
          STUDIO_API_URL: studioOrigin, STUDIO_INBOX_KEY: studioKey, STUDIO_TENANT_ID: tenant, STUDIO_ACTOR_ID: studioActor,
          RLGYM_API_URL: gymOrigin, RLGYM_WORKSPACE: 'g3-r-fixture', RLGYM_FORGE_CLIENT_KEY: argument('G3_R_GYM_FROM_AUTHORING'),
          ANVIL_CREDENTIAL_NOT_AFTER: new Date(Date.now() + 86_400_000).toISOString(),
        }),
        db, g3rFixtureTenantId: tenant, pingRedis: async () => true,
        outboundFetch: outbound, storage: fixtureStorage(), email: new MemoryEmailSender(), embeddings: new HashingEmbeddingProvider(),
      });
      await app.listen({ host: '127.0.0.1', port: 18232 });
      info({ status: 'serving', tenant, origin: authoring, approvals: 'fixture_only' });
      await new Promise<void>((resolve) => {
        process.once('SIGINT', resolve);
        process.once('SIGTERM', resolve);
      });
      await app.close();
      return;
    }
    if (!file || !['prepare', 'stage-source', 'stage-drafts', 'stage-reviewed-source', 'record'].includes(mode ?? '')) throw new Error('Use serve, prepare, stage-source, stage-drafts, stage-reviewed-source or record. Each work mode takes a manifest path.');
    const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
    const studio = new StudioClient({ apiUrl: studioOrigin, key: studioKey, tenantId: tenant, actorId: studioActor, actorRoles: 'service' }, outbound);

    if (mode === 'prepare') {
      const manifest = z.object({ families: z.array(Release).min(1).max(8) }).strict().parse(raw);
      const sme = await db.smeUser.findFirstOrThrow({ where: { clientId: tenant, contactEmail: smeEmail } });
      const cookie = await fixtureCookie(fixturePassword);
      for (const item of manifest.families) {
        try {
          const projectName = `G3-R-M ${item.family}`;
          const current = await db.project.findFirst({
            where: { clientId: tenant, name: projectName },
            select: { id: true, studioBindingEvents: { take: 1, orderBy: { sequence: 'desc' }, select: { bundleSha256: true } } },
          });
          const headers = { Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': `g3-r-${item.family}-${item.ref.bundle_sha256}` };
          const review_only = { ...item.ref, reason: 'A-59 isolated mechanical proof only.', sme_user_ids: [sme.id] };
          const prepared = current ? current.studioBindingEvents[0]?.bundleSha256 === item.ref.bundle_sha256
            ? await fetch(`${authoring}/api/v1/projects/${current.id}`, { redirect: 'error', headers })
            : await fetch(`${authoring}/api/v1/projects/${current.id}/setup/move`, {
              method: 'POST', redirect: 'error', headers, body: JSON.stringify({ review_only }),
            })
            : await fetch(`${authoring}/api/v1/projects`, {
              method: 'POST', redirect: 'error', headers, body: JSON.stringify({ name: projectName, testOnly: true, review_only }),
            });
          if (!prepared.ok) throw new Error(`Authoring project refused (${prepared.status}): ${await prepared.text()}`);
          const project = z.object({
            id: z.string().uuid(),
            benchmark_binding: z.object({ state: z.literal('review_only'), bundle_sha256: z.literal(item.ref.bundle_sha256) }),
          }).parse(await prepared.json());
          const coverage = verifiedCoverageProjection(item.ref.bundle_sha256, await studio.readV3CoverageRows(item.ref.bundle_sha256));
          info({ family: item.family, project_id: project.id, binding: project.benchmark_binding, coverage_rows_sha256: coverage?.sha256 ?? null });
          if (!coverage?.rows.length) process.exitCode = 1;
        } catch (error) {
          info({ family: item.family, error: error instanceof Error ? error.message : 'Fixture preparation failed.' });
          process.exitCode = 1;
        }
      }
      return;
    }

    if (mode === 'stage-source') {
      const manifest = z.object({ families: z.array(Source).min(1).max(8) }).strict().parse(raw);
      const cookie = await fixtureCookie(fixturePassword);
      for (const item of manifest.families) {
        const project = await db.project.findFirst({
          where: { id: item.project_id, clientId: tenant, name: `G3-R-M ${item.family}` },
          select: { studioBindingEvents: { take: 1, orderBy: { sequence: 'desc' }, select: { state: true } } },
        });
        if (project?.studioBindingEvents[0]?.state !== 'review_only') {
          info({ family: item.family, error: 'The exact isolated fixture project was not found.' });
          process.exitCode = 1;
          continue;
        }
        const fileName = basename(item.path);
        if (!/^[^.][^/]*\.(docx|txt|md|pdf)$/i.test(fileName)) {
          throw new Error('Import only a source policy document as Word, text, Markdown or PDF.');
        }
        const bytes = await readFile(item.path);
        if (createHash('sha256').update(bytes).digest('hex') !== item.sha256) {
          info({ family: item.family, error: 'The selected source file did not match its SHA-256.' });
          process.exitCode = 1;
          continue;
        }
        const document = new FormData();
        document.append('title', fileName);
        document.append('file', new Blob([new Uint8Array(bytes)]), fileName);
        const imported = await fetch(`${authoring}/api/v1/projects/${item.project_id}/policy/documents`, {
          method: 'POST', redirect: 'error', headers: { Cookie: cookie, 'Idempotency-Key': `g3-r-policy-${item.family}-${item.sha256}` },
          body: document,
        });
        if (!imported.ok) {
          info({ family: item.family, status: imported.status, error: await imported.text() });
          process.exitCode = 1;
          continue;
        }
        const result = z.object({ documentId: z.string().uuid(), version: z.object({ sha256: z.literal(item.sha256), version: z.number().int().positive() }) }).parse(await imported.json());
        info({ family: item.family, project_id: item.project_id, document_id: result.documentId, source_sha256: result.version.sha256, document_version: result.version.version });
      }
      return;
    }

    if (mode === 'stage-drafts') {
      const manifest = z.object({ rules: z.array(DraftRule).min(1).max(100) }).strict().parse(raw);
      const cookie = await fixtureCookie(fixturePassword);
      for (const rule of manifest.rules) {
        const project = await db.project.findFirst({
          where: { id: rule.project_id, clientId: tenant, name: `G3-R-M ${rule.family}` },
          select: { studioBindingEvents: { take: 1, orderBy: { sequence: 'desc' }, select: { state: true } } },
        });
        if (project?.studioBindingEvents[0]?.state !== 'review_only') {
          info({ family: rule.family, rule_key: rule.key, error: 'The exact isolated fixture project was not found.' });
          process.exitCode = 1;
          continue;
        }
        const policy = `${authoring}/api/v1/projects/${rule.project_id}/policy`;
        const cited = await fetch(`${policy}/document-versions/${rule.document_version_id}/text`, { redirect: 'error', headers: { Cookie: cookie } });
        const source = cited.ok ? z.object({ sha256: Hash, text: z.string() }).parse(await cited.json()) : null;
        if (source?.sha256 !== rule.document_sha256 || !source.text.includes(rule.quote)) {
          info({ family: rule.family, rule_key: rule.key, error: 'The exact clause quote was not found in its pinned source document.' });
          process.exitCode = 1;
          continue;
        }
        const inserted = await fetch(`${policy}/rules`, {
          method: 'POST', redirect: 'error',
          headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': `g3-r-draft-${rule.family}-${rule.key}-${jcsSha256(rule)}` },
          body: JSON.stringify({
            documentVersionId: rule.document_version_id, ruleKey: rule.key,
            body: {
              title: rule.title, requirement: rule.quote,
              requirementType: rule.provenance === 'synthetic_fixture_gap' ? 'definition' : 'obligation',
              applicability: { conditionText: `Within the scope of ${rule.key} in the cited source.` },
              ...(rule.provenance === 'synthetic_fixture_gap' ? { uncertainty: ['Synthetic fixture assumption. No owner policy approval.'] } : {}),
            },
            citations: [{ fieldPath: 'requirement', role: 'supports', quote: rule.quote }],
          }),
        });
        if (!inserted.ok) {
          info({ family: rule.family, rule_key: rule.key, status: inserted.status, error: await inserted.text() });
          process.exitCode = 1;
          continue;
        }
        const draft = z.object({
          ruleId: z.string().uuid(), ruleKey: z.literal(rule.key), versionId: z.string().uuid(),
          state: z.enum(['DRAFT', 'NEEDS_DEFINITION']), contentHash: Hash,
        }).parse(await inserted.json());
        info({ family: rule.family, project_id: rule.project_id, ...draft, document_version_id: rule.document_version_id, source_sha256: rule.document_sha256, provenance: rule.provenance });
      }
      return;
    }

    if (mode === 'stage-reviewed-source') {
      const sources = z.object({ sources: z.array(ReviewedSource).min(1).max(8) }).strict().parse(raw);
      const operator = await db.user.findFirstOrThrow({ where: { clientId: tenant, email: adminEmail }, select: { id: true } });
      const archiveName = 'G3-R-M historical policy mirror';
      const domain = await db.domain.upsert({
        where: { clientId_name: { clientId: tenant, name: archiveName } }, create: { clientId: tenant, name: archiveName }, update: {},
      });
      const mirrorId = 'a59a5900-357f-48b9-8b1e-738c4f25a610';
      const template = await db.template.upsert({
        where: { id: mirrorId },
        create: { id: mirrorId, lineageId: mirrorId, clientId: tenant, domainId: domain.id, workflowName: archiveName, status: 'ARCHIVED', skills: [], taskModes: ['AUTHORING'] },
        update: {},
      });
      if (template.clientId !== tenant || template.status !== 'ARCHIVED') throw new Error('The archive template is outside the fixture scope.');
      for (const item of sources.sources) {
        const origin = FixturePolicyIdentity.parse(JSON.parse(item.bytes));
        if (sha256(item.bytes) !== item.bytes_sha256 || origin.export.project_id !== item.source_project_id ||
          origin.export.library_revision !== item.revision || origin.rules.length !== item.rules) {
          throw new Error(`The historical source policy ${item.source_project_id} failed its bytes, project or revision check.`);
        }
        await db.$transaction(async (tx) => {
          const source = await tx.project.upsert({
            where: { id: item.source_project_id },
            create: {
              id: item.source_project_id, clientId: tenant, ownerId: operator.id, templateId: template.id, templateVersion: template.version,
              name: `G3-R-M archive mirror of ${item.source_name}`, status: 'ARCHIVED', testOnly: true,
            },
            update: {},
          });
          if (source.status !== 'ARCHIVED' || source.clientId !== tenant || !source.testOnly) throw new Error('The archive mirror already belongs to a different scope.');
          const existing = await tx.policyLibraryExport.findUnique({ where: { projectId_revision: { projectId: source.id, revision: item.revision } } });
          if (existing && existing.bytesSha256 !== item.bytes_sha256) throw new Error('The isolated source revision is already pinned to a different SHA-256.');
          if (!existing) await tx.policyLibraryExport.create({ data: {
            clientId: tenant, projectId: source.id, revision: item.revision, exportId: item.export_id, contentSha256: item.content_sha256,
            bytes: item.bytes, bytesSha256: item.bytes_sha256, rules: item.rules, versions: item.versions,
            createdById: item.published_by_id, publishedRole: item.published_role, createdAt: new Date(item.created_at),
          } });
        });
        info({ source_project_id: item.source_project_id, revision: item.revision, sha256: item.bytes_sha256, scope: 'isolated source archive mirror' });
      }
      return;
    }

    const manifest = z.object({ families: z.array(Approval).min(1).max(8) }).strict().parse(raw);
    for (const item of manifest.families) {
      const project = await db.project.findFirst({
        where: { id: item.project_id, clientId: tenant, name: `G3-R-M ${item.family}`, testOnly: true },
        select: { studioBindingEvents: { take: 1, orderBy: { sequence: 'desc' } } },
      });
      const binding = project?.studioBindingEvents[0];
      if (binding?.state !== 'review_only' || binding.bundleSha256 !== item.bundle_sha256) {
        throw new Error(`${item.family} is missing the exact review-only Studio binding.`);
      }
      const stored = await db.policyLibraryExport.findFirst({
        where: { clientId: tenant, projectId: item.project_id, revision: item.policy_library.revision, bytesSha256: item.policy_library.sha256 },
      });
      const published = stored && FixturePolicyIdentity.safeParse(JSON.parse(stored.bytes)).data;
      if (!stored || !published || sha256(stored.bytes) !== item.policy_library.sha256 ||
        published.export.project_id !== item.project_id || published.export.library_revision !== item.policy_library.revision) {
        throw new Error(`${item.family} has no exact hash-verified Authoring policy library.`);
      }
      const policyAudit = await db.auditEvent.findFirst({
        where: {
          clientId: tenant, entityType: 'PolicyLibraryExport', entityId: stored.id,
          action: { in: ['policy.library_source_linked', 'policy.fixture_library_drafted'] },
        },
        select: { after: true },
      });
      const provenance = z.object({ bundle_sha256: z.literal(item.bundle_sha256) }).safeParse(policyAudit?.after).data;
      if (!provenance) throw new Error(`${item.family} library provenance was not staged for this exact bundle.`);
      const coverage = verifiedCoverageProjection(item.bundle_sha256, await studio.readV3CoverageRows(item.bundle_sha256));
      if (coverage?.sha256 !== item.coverage_rows_sha256 || !coverage.rows.length) throw new Error(`${item.family} has no exact approved coverage rows.`);
      const body = FixtureApproval.parse({
        schema_version: 'adi.forge.g3-r-fixture-approval.v1',
        project_id: item.project_id, bundle_sha256: item.bundle_sha256,
        policy_library: item.policy_library, coverage_rows_sha256: coverage.sha256,
        approvals: ['coverage_approval', 'procedure', 'coverage_attestation'].map((scope) => ({
          scope, ...fixtureApprover,
        })),
      });
      const hash = jcsSha256(body);
      const existing = await db.benchmarkV3FixtureApproval.findUnique({ where: { sha256: hash } });
      if (!existing) {
        await db.benchmarkV3FixtureApproval.create({
          data: { clientId: tenant, projectId: item.project_id, bundleSha: item.bundle_sha256, sha256: hash, body },
        }).catch((error: unknown) => {
          if (!(error instanceof Error) || !('code' in error) || error.code !== 'P2002') throw error;
        });
      }
      const localSource = `${authoring}/api/v1/integrations/studio/g3-r-fixture-approvals/${hash}/policy-library?project_id=${item.project_id}`;
      const policy = await fetch(localSource, { headers: { Authorization: `Bearer ${studioInbound}` }, redirect: 'error' });
      const readback = await policy.text();
      if (!policy.ok || policy.headers.get('X-ADI-Content-SHA256') !== item.policy_library.sha256 || readback !== stored.bytes) {
        throw new Error(`${item.family} fixture policy library pull failed exact-byte verification.`);
      }
      info({ family: item.family, approval_sha256: hash, policy_rules: published.rules.length, ...body });
    }
  } finally {
    await db.$disconnect();
  }
}

await main();
