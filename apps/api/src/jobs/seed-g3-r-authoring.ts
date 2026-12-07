import { createHash } from 'node:crypto';
import { ClauseCondition, PolicyRuleBody, RuleLibraryMeta } from '@praxis/shared';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve, sep } from 'node:path';
import { z } from 'zod';
import { seed } from '../../prisma/seed';
import { jcs, jcsSha256 } from '../anvil/jcs';
import type { FetchLike } from '../anvil/rlgym-client';
import { StudioClient } from '../anvil/studio-client';
import { buildApp } from '../app';
import { FixtureApproval, FixturePolicyIdentity, FixturePolicyRef, FixtureSimulation, FixtureSourceGaps, FixtureValues, fixtureApprover, fixtureValuesMatchGaps, fixtureValuesProjection, missingFixtureClauseSources } from '../benchmark-v3/fixture-approval';
import { verifiedCoverageProjection } from '../benchmark-v3/coverage-rows';
import { fixtureFactCatalog, projectValuesRequirements, unmappedValues } from '../benchmark-v3/project-values';
import { loadConfig } from '../config';
import { createDb } from '../db';
import { sha256 } from '../lib/crypto';
import { loadVersionText } from '../policy/documents';
import { checkedEnrichment } from '../policy/enrich';
import { projectFactCatalog } from '../policy/fact-catalog';
import { buildPolicyLibrary } from '../policy/library-export';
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
const DerivedPolicySource = z.object({
  document: z.string().min(1), version: z.string().min(1), locator: z.string().min(1), sha256: Hash,
}).strict();
const DraftRule = z.object({
  family: Family, project_id: z.string().uuid(), document_version_id: z.string().uuid(), document_sha256: Hash,
  key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/),
  title: z.string().trim().min(1).max(500),
  quote: z.string().trim().min(1).max(4000),
  requirement: z.string().trim().min(1).max(4000).optional(),
  provenance: z.enum(['verified_sop_quote', 'synthetic_fixture_gap']),
  derived_from: DerivedPolicySource.optional(),
  original_source_file: z.string().min(1).optional(),
}).strict().refine((input) => Boolean(input.derived_from) === Boolean(input.original_source_file) && (!input.requirement || Boolean(input.derived_from)));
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
  policy_library: FixturePolicyRef,
  project_values: FixturePolicyRef.optional(),
  supplemental_policy_library: FixturePolicyRef.optional(),
  simulation: FixtureSimulation.optional(),
  source_gaps: FixtureSourceGaps.optional(),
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
    if (!file || !['prepare', 'stage-source', 'stage-drafts', 'stage-reviewed-source', 'stage-values', 'stage-catalog', 'stage-conditions', 'stage-fixture-library', 'record'].includes(mode ?? '')) throw new Error('Use serve, prepare, stage-source, stage-drafts, stage-reviewed-source, stage-values, stage-catalog, stage-conditions, stage-fixture-library or record. Each work mode takes a manifest path.');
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
        if (rule.original_source_file && rule.derived_from) {
          const name = basename(rule.original_source_file);
          if (!/^[^.][^/]*\.(docx|txt|md|pdf|xlsx|jdm\.json)$/i.test(name) ||
            createHash('sha256').update(await readFile(rule.original_source_file)).digest('hex') !== rule.derived_from.sha256) {
            throw new Error(`${rule.key}: original supplemental policy source did not match its SHA-256.`);
          }
        }
        const policy = `${authoring}/api/v1/projects/${rule.project_id}/policy`;
        const cited = await fetch(`${policy}/document-versions/${rule.document_version_id}/text`, { redirect: 'error', headers: { Cookie: cookie } });
        const source = cited.ok ? z.object({ sha256: Hash, text: z.string() }).parse(await cited.json()) : null;
        if (source?.sha256 !== rule.document_sha256 || !source.text.includes(rule.quote)) {
          info({ family: rule.family, rule_key: rule.key, error: 'The exact clause quote was not found in its pinned source document.' });
          process.exitCode = 1;
          continue;
        }
        const { original_source_file: _sourceFile, derived_from: _derivedFrom, ...draftCommand } = rule;
        const inserted = await fetch(`${policy}/rules`, {
          method: 'POST', redirect: 'error',
          headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': `g3-r-draft-${rule.family}-${rule.key}-${jcsSha256(draftCommand)}` },
          body: JSON.stringify({
            documentVersionId: rule.document_version_id, ruleKey: rule.key,
            body: {
              title: rule.title, requirement: rule.requirement ?? rule.quote,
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
        if (rule.derived_from) {
          const original = rule.derived_from;
          await db.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'g3-r-draft-source:' + draft.versionId}))`;
            const prior = await tx.auditEvent.findFirst({ where: {
              clientId: tenant, entityType: 'PolicyRuleVersion', entityId: draft.versionId, action: 'policy.fixture_rule_source_verified',
            } });
            const evidence = { ...fixtureApprover, project_id: rule.project_id, content_sha256: draft.contentHash,
              document_version_id: rule.document_version_id, captured_source_sha256: rule.document_sha256, derived_from: original };
            if (prior && jcsSha256(prior.after) !== jcsSha256(evidence)) throw new Error(`${rule.key}: provenance changed across retry.`);
            if (!prior) await tx.auditEvent.create({ data: {
              clientId: tenant, entityType: 'PolicyRuleVersion', entityId: draft.versionId, actorType: 'SYSTEM',
              action: 'policy.fixture_rule_source_verified', after: evidence,
            } });
          });
        }
        info({ family: rule.family, project_id: rule.project_id, ...draft, document_version_id: rule.document_version_id,
          source_sha256: rule.document_sha256, provenance: rule.provenance, derived_from: rule.derived_from });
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

    if (mode === 'stage-catalog') {
      const CatalogTarget = Approval.pick({ family: true, project_id: true, bundle_sha256: true });
      const manifest = z.object({ families: z.array(CatalogTarget).min(1).max(8) }).strict().parse(raw);
      const cookie = await fixtureCookie(fixturePassword);
      for (const item of manifest.families) {
        try {
          const project = await db.project.findFirst({
            where: { id: item.project_id, clientId: tenant, name: `G3-R-M ${item.family}`, testOnly: true },
            select: { studioBindingEvents: { take: 1, orderBy: { sequence: 'desc' } } },
          });
          const binding = project?.studioBindingEvents[0];
          if (binding?.state !== 'review_only' || binding.bundleSha256 !== item.bundle_sha256) throw new Error(`${item.family} is not bound for exact review.`);
          const requirements = await projectValuesRequirements((bundle) => studio.readProjectValueRequirements(bundle), item.bundle_sha256);
          const catalog = fixtureFactCatalog(requirements);
          const headers = { Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': `g3-r-facts-${requirements.requirements_sha256}` };
          const endpoint = `${authoring}/api/v1/projects/${item.project_id}/policy/fact-catalog`;
          const importResult = await fetch(endpoint, { method: 'PUT', redirect: 'error', headers, body: jcs(catalog) });
          if (!importResult.ok) throw new Error(`Catalog import refused (${importResult.status}): ${await importResult.text()}`);
          const readResult = await fetch(endpoint, { redirect: 'error', headers });
          const staged = readResult.ok && z.object({ catalog: z.unknown(), version: z.number().int() }).parse(await readResult.json());
          if (!staged || jcsSha256(staged.catalog) !== jcsSha256(catalog)) throw new Error('The saved project catalog did not match the verified projection.');
          info({ ...item, requirements_sha256: requirements.requirements_sha256, catalog_id: catalog.catalog_id, catalog_sha256: jcsSha256(catalog),
            facts: catalog.facts, unsupported_fact_ids: requirements.requirements.unsupported_fact_ids ?? [],
          });
        } catch (error) {
          info({ ...item, error: error instanceof Error ? error.message : 'Project fact catalog import failed.' });
          process.exitCode = 1;
        }
      }
      return;
    }

    if (mode === 'stage-conditions') {
      const DraftPatch = z.object({
        family: Family, project_id: z.string().uuid(), bundle_sha256: Hash, rule_id: z.string().uuid(), draft_sha256: Hash,
        source_sha256: Hash, locator: z.string().min(1), source_quote: z.string().min(1),
        condition: ClauseCondition, library: RuleLibraryMeta.required({ kind: true, issuer: true, jurisdiction: true, subject: true, scope: true }),
      }).strict();
      const manifest = z.object({ rules: z.array(DraftPatch).min(1).max(100) }).strict().parse(raw);
      const cookie = await fixtureCookie(fixturePassword);
      for (const item of manifest.rules) {
        try {
          const project = await db.project.findFirst({
            where: { id: item.project_id, clientId: tenant, name: `G3-R-M ${item.family}`, testOnly: true },
            select: { studioBindingEvents: { take: 1, orderBy: { sequence: 'desc' } } },
          });
          const binding = project?.studioBindingEvents[0];
          if (binding?.state !== 'review_only' || binding.bundleSha256 !== item.bundle_sha256) throw new Error('Project is not bound for exact review.');
          const requirements = await projectValuesRequirements((bundle) => studio.readProjectValueRequirements(bundle), item.bundle_sha256);
          const expectedCatalog = fixtureFactCatalog(requirements);
          const catalog = await projectFactCatalog(db, item.project_id);
          if (jcsSha256(catalog) !== jcsSha256(expectedCatalog)) throw new Error('Import the exact Studio fact catalog first.');
          const inputSha = jcsSha256(item);
          const rule = await db.policyRule.findFirst({
            where: { clientId: tenant, projectId: item.project_id, id: item.rule_id },
            select: { ruleKey: true, versions: {
              where: { state: 'DRAFT' }, orderBy: { version: 'desc' }, take: 1,
              include: { citations: { include: { documentVersion: { include: { document: true } } } } },
            } },
          });
          const previous = rule?.versions[0];
          const source = previous?.citations.find((citation) => citation.role === 'supports' && citation.resolution === 'RESOLVED' &&
            citation.documentVersion.sha256 === item.source_sha256 && citation.quote === item.source_quote);
          if (!rule || !previous || !source) throw new Error('No matching exact sourced draft citation.');
          const staged = await db.auditEvent.findFirst({ where: {
            clientId: tenant, entityType: 'PolicyRuleVersion', entityId: previous.id, action: 'policy.fixture_rule_source_verified',
            after: { path: ['input_sha256'], equals: inputSha },
          } });
          const cached = z.object({ content_sha256: z.literal(previous.contentHash), requirements_sha256: z.literal(requirements.requirements_sha256) }).safeParse(staged?.after);
          if (!cached.success && previous.contentHash !== item.draft_sha256) throw new Error('The draft changed since its source manifest was prepared.');
          const prior = PolicyRuleBody.parse(previous.body);
          const checked = checkedEnrichment([{ ruleKey: rule.ruleKey, condition: item.condition, library: item.library, jurisdictions: [item.library.jurisdiction] }], [{
            ruleKey: rule.ruleKey, title: prior.title, requirement: prior.requirement, quotes: [source.quote],
            conditionText: prior.applicability.conditionText, jurisdictions: [item.library.jurisdiction],
          }], catalog)[0];
          if (!checked || checked.problems.length || checked.content.condition === undefined) {
            throw new Error(checked?.problems.join(' ') || 'No verified structured condition.');
          }
          const endpoint = `${authoring}/api/v1/projects/${item.project_id}/policy`;
          const headers = { Cookie: cookie, 'Content-Type': 'application/json' };
          const body = { ...prior, condition: checked.content.condition, library: item.library };
          let updated = { versionId: previous.id, state: 'DRAFT' as const, contentHash: previous.contentHash };
          if (!cached.success) {
            if (jcs(body) !== jcs(prior)) {
              const result = await fetch(`${endpoint}/rules/${item.rule_id}`, {
                method: 'PUT', redirect: 'error', headers: { ...headers, 'Idempotency-Key': `g3-r-condition-${inputSha}` },
                body: jcs({ expectedContentHash: item.draft_sha256, body }),
              });
              if (!result.ok) throw new Error(`Typed draft edit refused (${result.status}): ${await result.text()}`);
              updated = z.object({ versionId: z.string().uuid(), state: z.literal('DRAFT'), contentHash: Hash }).parse(await result.json());
            }
            const oldProof = await db.auditEvent.findFirst({
              where: { clientId: tenant, entityType: 'PolicyRuleVersion', entityId: previous.id, action: 'policy.fixture_rule_source_verified',
                after: { path: ['content_sha256'], equals: item.draft_sha256 } },
              orderBy: { createdAt: 'desc' },
            });
            const derived = z.object({ derived_from: DerivedPolicySource }).safeParse(oldProof?.after).data?.derived_from;
            await db.$transaction(async (tx) => {
              await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'g3-r-draft-source:' + updated.versionId}))`;
              const exists = await tx.auditEvent.findFirst({ where: { clientId: tenant, entityType: 'PolicyRuleVersion',
                entityId: updated.versionId, action: 'policy.fixture_rule_source_verified', after: { path: ['input_sha256'], equals: inputSha } } });
              if (!exists) await tx.auditEvent.create({ data: {
                clientId: tenant, entityType: 'PolicyRuleVersion', entityId: updated.versionId, actorType: 'SYSTEM',
                action: 'policy.fixture_rule_source_verified', after: {
                  ...fixtureApprover, project_id: item.project_id, content_sha256: updated.contentHash, document_version_id: source.documentVersionId,
                  captured_source_sha256: item.source_sha256, locator: item.locator, requirements_sha256: requirements.requirements_sha256, input_sha256: inputSha,
                  ...(derived ? { derived_from: derived } : {}),
                },
              } });
            });
          }
          const doc = await fetch(`${endpoint}/documents/${source.documentVersion.documentId}/library`, {
            method: 'PUT', redirect: 'error',
            headers: { ...headers, 'Idempotency-Key': `g3-r-sop-meta-${source.documentVersionId}-${item.library.jurisdiction}` },
            body: jcs({ kind: 'bank_policy', jurisdiction: item.library.jurisdiction }),
          });
          if (!doc.ok) throw new Error(`SOP metadata refused (${doc.status}): ${await doc.text()}`);
          info({ family: item.family, project_id: item.project_id, rule_key: rule.ruleKey, ...updated,
            source_sha256: item.source_sha256, locator: item.locator, requirements_sha256: requirements.requirements_sha256 });
        } catch (error) {
          info({ family: item.family, rule_id: item.rule_id, error: error instanceof Error ? error.message : 'Typed draft could not be checked.' });
          process.exitCode = 1;
        }
      }
      return;
    }

    if (mode === 'stage-fixture-library') {
      const RulePin = z.object({
        rule_key: z.string().min(1), version_id: z.string().uuid(), content_sha256: Hash, source_sha256: Hash,
        provenance: z.enum(['verified_sop_quote', 'synthetic_fixture_gap']),
      }).strict();
      const LibraryInput = Approval.pick({ family: true, project_id: true, bundle_sha256: true, simulation: true }).extend({
        rules: z.array(RulePin).min(1).max(100), purpose: z.enum(['primary', 'supplemental']).default('primary'),
      });
      const manifest = z.object({ families: z.array(LibraryInput).min(1).max(8) }).strict().parse(raw);
      const operator = await db.user.findFirstOrThrow({ where: { clientId: tenant, email: adminEmail }, select: { id: true } });
      const storage = fixtureStorage();
      for (const item of manifest.families) {
        const requirements = await projectValuesRequirements((bundle) => studio.readProjectValueRequirements(bundle), item.bundle_sha256);
        const expectedCatalog = fixtureFactCatalog(requirements);
        const outcome = await db.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${item.project_id}::uuid AND client_id = ${tenant}::uuid FOR UPDATE`;
          const project = await tx.project.findFirst({
            where: { id: item.project_id, clientId: tenant, name: `G3-R-M ${item.family}`, testOnly: true },
            select: { studioBindingEvents: { take: 1, orderBy: { sequence: 'desc' } } },
          });
          const binding = project?.studioBindingEvents[0];
          if (binding?.state !== 'review_only' || binding.bundleSha256 !== item.bundle_sha256) throw new Error(`${item.family} is not bound for exact review.`);
          const rules = new Map(item.rules.map((pin) => [pin.rule_key, {
            versionId: pin.version_id, contentHash: pin.content_sha256, sourceSha256: pin.source_sha256,
          }]));
          if (rules.size !== item.rules.length) throw new Error(`${item.family} has ambiguous fixture library draft pins.`);
          const catalog = await projectFactCatalog(tx, item.project_id);
          if (jcsSha256(catalog) !== jcsSha256(expectedCatalog)) throw new Error(`${item.family} needs its exact Studio fact catalog for this bundle.`);
          const ruleSources = await Promise.all(item.rules.map(async (pin) => {
            const saved = await tx.auditEvent.findFirst({ where: {
              clientId: tenant, entityType: 'PolicyRuleVersion', entityId: pin.version_id, action: 'policy.fixture_rule_source_verified',
              AND: [{ after: { path: ['content_sha256'], equals: pin.content_sha256 } },
                { after: { path: ['requirements_sha256'], equals: requirements.requirements_sha256 } }],
            }, orderBy: { createdAt: 'desc' } });
            const source = z.object({
              content_sha256: z.literal(pin.content_sha256), captured_source_sha256: z.literal(pin.source_sha256),
              requirements_sha256: z.literal(requirements.requirements_sha256), locator: z.string().min(1), derived_from: DerivedPolicySource.optional(),
            }).safeParse(saved?.after);
            return { rule_key: pin.rule_key, source: source.data };
          }));
          const originals = ruleSources.flatMap(({ rule_key, source }) => source?.derived_from ? [{ rule_key,
            captured_source_sha256: source.captured_source_sha256, derived_from: source.derived_from }] : []);
          const unverified = ruleSources.filter(({ source }) => !source || (item.purpose === 'supplemental' && !source.derived_from))
            .map(({ rule_key }) => `${rule_key}: missing verified condition and locator for the pinned requirements.`);
          const at = new Date();
          const built = await buildPolicyLibrary(tx, tenant, item.project_id, {
            loadText: (version) => loadVersionText(storage, version),
            fixtureReview: { approver: fixtureApprover.fixture_approver_id, at, simulationEpoch: item.simulation?.epoch, rules },
          });
          if (built.problems.length || unverified.length) {
            return { status: 'blocked', problems: [...built.problems, ...unverified], ...built.counts };
          }
          const inputSha256 = jcsSha256(item);
          const prior = await tx.auditEvent.findFirst({
            where: { clientId: tenant, entityType: 'PolicyLibraryExport', action: 'policy.fixture_library_drafted', after: { path: ['input_sha256'], equals: inputSha256 } },
          });
          if (prior) {
            const existing = await tx.policyLibraryExport.findFirstOrThrow({
              where: { id: prior.entityId, clientId: tenant, projectId: item.project_id, publishedRole: 'DRAFT' },
            });
            if (sha256(existing.bytes) !== existing.bytesSha256) throw new Error(`${item.family} draft library hash changed.`);
            return { status: 'fixture_draft', revision: existing.revision, sha256: existing.bytesSha256, ...built.counts };
          }
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'policy-library:' + item.project_id}))`;
          const latest = await tx.policyLibraryExport.findFirst({
            where: { clientId: tenant, projectId: item.project_id }, orderBy: { revision: 'desc' },
          });
          const revision = (latest?.revision ?? 0) + 1;
          const contentSha256 = jcsSha256(built.content);
          const exportId = `plx-${contentSha256.slice(0, 16)}-r${revision}`;
          const bytes = jcs({ ...built.content, export: {
            export_id: exportId, project_id: item.project_id, library_revision: revision,
            exported_at: at.toISOString(), exported_by: fixtureApprover.fixture_approver_id,
          } });
          const row = await tx.policyLibraryExport.create({
            data: {
              clientId: tenant, projectId: item.project_id, revision, exportId, contentSha256,
              bytes, bytesSha256: sha256(bytes), rules: built.counts.rules, versions: built.counts.versions,
              createdById: operator.id, publishedRole: 'DRAFT',
            },
          });
          await tx.auditEvent.create({
            data: { clientId: tenant, actorType: 'SYSTEM', entityType: 'PolicyLibraryExport', entityId: row.id, action: 'policy.fixture_library_drafted',
              after: { ...fixtureApprover, project_id: item.project_id, bundle_sha256: item.bundle_sha256, sha256: row.bytesSha256,
                input_sha256: inputSha256, rules: item.rules, purpose: item.purpose, originals,
                ...(item.simulation ? { simulation: item.simulation } : {}),
              },
            },
          });
          return { status: 'fixture_draft', revision, sha256: row.bytesSha256, ...built.counts };
        });
        info({ family: item.family, project_id: item.project_id, bundle_sha256: item.bundle_sha256, ...outcome });
        if (outcome.status === 'blocked') process.exitCode = 1;
      }
      return;
    }

    if (mode === 'stage-values') {
      const ValuesInput = Approval.pick({ family: true, project_id: true, bundle_sha256: true }).extend({ values: FixtureValues });
      const manifest = z.object({ families: z.array(ValuesInput).min(1).max(8) }).strict().parse(raw);
      const cookie = await fixtureCookie(fixturePassword);
      for (const item of manifest.families) {
        const project = await db.project.findFirst({
          where: { id: item.project_id, clientId: tenant, name: `G3-R-M ${item.family}`, testOnly: true },
          select: { studioBindingEvents: { take: 1, orderBy: { sequence: 'desc' } } },
        });
        const binding = project?.studioBindingEvents[0];
        if (binding?.state !== 'review_only' || binding.bundleSha256 !== item.bundle_sha256) throw new Error(`${item.family} is not bound for exact review.`);
        const valuesSha = jcsSha256(item.values);
        const result = await fetch(`${authoring}/api/v1/projects/${item.project_id}/setup/imports`, {
          method: 'POST', redirect: 'error',
          headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': `g3-r-values-${item.bundle_sha256}-${valuesSha}` },
          body: JSON.stringify({ values: item.values }),
        });
        if (!result.ok) throw new Error(`${item.family} project values import failed: ${result.status} ${await result.text()}`);
        const staged = z.object({ revision: z.number().int().positive(), sha256: z.literal(valuesSha), unmapped: z.array(z.string()) }).parse(await result.json());
        info({ family: item.family, project_id: item.project_id, bundle_sha256: item.bundle_sha256, ...staged });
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
      async function exactPolicy(ref: z.infer<typeof FixturePolicyRef>, purpose: 'primary' | 'supplemental') {
        const stored = await db.policyLibraryExport.findFirst({
          where: { clientId: tenant, projectId: item.project_id, revision: ref.revision, bytesSha256: ref.sha256, publishedRole: 'DRAFT' },
        });
        const persisted: unknown = stored && JSON.parse(stored.bytes);
        const published = FixturePolicyIdentity.safeParse(persisted).data;
        if (!stored || !published || sha256(stored.bytes) !== ref.sha256 || published.export.project_id !== item.project_id ||
          published.export.library_revision !== ref.revision) {
          throw new Error(`${item.family} has no exact hash-verified ${purpose} Authoring policy library.`);
        }
        const policyAudit = await db.auditEvent.findFirst({
          where: {
            clientId: tenant, entityType: 'PolicyLibraryExport', entityId: stored.id,
            action: { in: purpose === 'supplemental' ? ['policy.fixture_library_drafted'] : ['policy.library_source_linked', 'policy.fixture_library_drafted'] },
          },
          select: { action: true, after: true },
        });
        const provenance = z.object({
          bundle_sha256: z.literal(item.bundle_sha256), simulation: FixtureSimulation.optional(), purpose: z.enum(['primary', 'supplemental']).optional(),
          originals: z.array(z.object({ rule_key: z.string(), captured_source_sha256: Hash, derived_from: DerivedPolicySource })).default([]),
        }).safeParse(policyAudit?.after).data;
        if (!provenance || (provenance.purpose && provenance.purpose !== purpose) ||
          (policyAudit?.action === 'policy.fixture_library_drafted' && jcs(provenance.simulation ?? null) !== jcs(item.simulation ?? null))) {
          throw new Error(`${item.family} policy provenance was not staged for this exact bundle and scope.`);
        }
        return { stored, persisted, published, provenance };
      }
      const policy = await exactPolicy(item.policy_library, 'primary');
      const supplement = item.supplemental_policy_library ? await exactPolicy(item.supplemental_policy_library, 'supplemental') : null;
      const libraries = supplement ? [policy, supplement] : [policy];
      const ruleIds = libraries.flatMap((library) => library.published.rules.map((rule) => rule.rule_id));
      const rules = new Set(ruleIds);
      if (rules.size !== ruleIds.length) throw new Error(`${item.family} policy revisions have overlapping rule IDs.`);
      const coverage = verifiedCoverageProjection(item.bundle_sha256, await studio.readV3CoverageRows(item.bundle_sha256));
      if (coverage?.sha256 !== item.coverage_rows_sha256 || !coverage.rows.length) throw new Error(`${item.family} has no exact approved coverage rows.`);
      const body = FixtureApproval.parse({
        schema_version: 'adi.forge.g3-r-fixture-approval.v1',
        project_id: item.project_id, bundle_sha256: item.bundle_sha256,
        policy_library: item.policy_library, project_values: item.project_values, coverage_rows_sha256: coverage.sha256,
        supplemental_policy_library: item.supplemental_policy_library, simulation: item.simulation,
        source_gaps: item.source_gaps?.slice().sort((a, b) => a.clause_id < b.clause_id ? -1 : a.clause_id === b.clause_id ? 0 : 1),
        approvals: ['coverage_approval', 'procedure', 'coverage_attestation'].map((scope) => ({
          scope, ...fixtureApprover,
        })),
      });
      const reference = body.project_values;
      if (reference) {
        const values = await db.projectValuesRevision.findFirst({
          where: { projectId: item.project_id, clientId: tenant, revision: reference.revision, sha256: reference.sha256 },
          include: { release: { select: { bundleSha256: true } } },
        });
        const projection = values && fixtureValuesProjection(body, values);
        const requirements = await projectValuesRequirements((bundle) => studio.readProjectValueRequirements(bundle), item.bundle_sha256);
        if (!projection || !values || values.requirementsSha256 !== requirements.requirements_sha256 ||
          !fixtureValuesMatchGaps(unmappedValues(projection.values, requirements.requirements), body.source_gaps)) {
          throw new Error(`${item.family} has unexplained unmapped project values for its exact Studio requirements.`);
        }
        for (const [clause, mapped] of Object.entries(projection.values.clause_map)) {
          if (!requirements.requirements.clause_ids.includes(clause) || (typeof mapped === 'string' && !rules.has(mapped))) {
            throw new Error(`${item.family} clause ${clause} does not map to a single rule in the exact policy library.`);
          }
        }
        const originals = new Map(libraries.flatMap((library) => library.provenance.originals).map((source) => [
          source.rule_key, { original: source.derived_from.sha256, captured: source.captured_source_sha256 },
        ]));
        const wrongSources = missingFixtureClauseSources(libraries.map((library) => library.persisted), projection.values, originals);
        if (wrongSources.length) throw new Error(`${item.family} clause source document SHA-256 did not match the pinned rules: ${wrongSources.join(', ')}.`);
      }
      const hash = jcsSha256(body);
      const existing = await db.benchmarkV3FixtureApproval.findUnique({ where: { sha256: hash } });
      if (!existing) {
        await db.benchmarkV3FixtureApproval.create({
          data: { clientId: tenant, projectId: item.project_id, bundleSha: item.bundle_sha256, sha256: hash, body },
        }).catch((error: unknown) => {
          if (!(error instanceof Error) || !('code' in error) || error.code !== 'P2002') throw error;
        });
      }
      for (const [i, library] of libraries.entries()) {
        const path = i === 0 ? 'policy-library' : 'supplemental-policy-library';
        const localSource = `${authoring}/api/v1/integrations/studio/g3-r-fixture-approvals/${hash}/${path}?project_id=${item.project_id}`;
        const response = await fetch(localSource, { headers: { Authorization: `Bearer ${studioInbound}` }, redirect: 'error' });
        if (!response.ok || response.headers.get('X-ADI-Content-SHA256') !== library.stored.bytesSha256 || await response.text() !== library.stored.bytes) {
          throw new Error(`${item.family} fixture ${path} pull failed exact-byte verification.`);
        }
      }
      if (reference) {
        const endpoint = `${authoring}/api/v1/integrations/studio/g3-r-fixture-approvals/${hash}/project-values?project_id=${item.project_id}`;
        const response = await fetch(endpoint, { headers: { Authorization: `Bearer ${studioInbound}` }, redirect: 'error' });
        const bytes = await response.text();
        const projection = z.object({ project_id: z.literal(item.project_id), bundle_sha256: z.literal(item.bundle_sha256),
          revision: z.literal(reference.revision), sha256: z.literal(reference.sha256), values: FixtureValues }).safeParse(JSON.parse(bytes)).data;
        if (!response.ok || response.headers.get('X-ADI-Content-SHA256') !== reference.sha256 || !projection ||
          jcsSha256(projection.values) !== reference.sha256 || jcs(JSON.parse(bytes)) !== bytes) {
          throw new Error(`${item.family} project-values pull did not match exact canonical bytes.`);
        }
      }
      info({ family: item.family, approval_sha256: hash, policy_rules: rules.size, ...body });
    }
  } finally {
    await db.$disconnect();
  }
}

await main();
