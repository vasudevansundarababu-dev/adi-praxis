import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { jcs, jcsSha256 } from '../anvil/jcs';
import { FixtureApproval, FixturePolicyIdentity, fixtureApprover, fixtureValuesProjection } from '../benchmark-v3/fixture-approval';
import { studioProposalData } from '../benchmark-v3/studio-release';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { AppError, notFound } from '../lib/errors';

const Query = z.object({ project_id: z.string().uuid() }).strict();
const Params = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) });
const endpoint = '/integrations/studio/g3-r-fixture-approvals/:sha256';
const access = { roles: [], apiClient: 'ANVIL' } as const;

/** Registered only by the isolated loopback fixture harness. */
export const g3rFixtureApprovalRoutes: FastifyPluginAsyncZod<{ db: Db; tenantId: string }> = async (app, { db, tenantId }) => {
  async function verify(request: { ip: string; apiClient?: { clientId: string } | null }, projectId: string, hash: string) {
    if (request.apiClient?.clientId !== tenantId || !['127.0.0.1', '::1'].includes(request.ip)) throw notFound('Fixture approval not found');
    const row = await db.benchmarkV3FixtureApproval.findFirst({ where: { clientId: tenantId, projectId, sha256: hash } });
    if (!row) throw notFound('Fixture approval not found');
    const body = FixtureApproval.safeParse(row.body).data;
    if (!body || body.project_id !== projectId || body.bundle_sha256 !== row.bundleSha || jcsSha256(row.body) !== row.sha256) {
      throw new AppError(409, 'FIXTURE_APPROVAL_HASH_MISMATCH', 'The fixture approval body did not match its pinned scope and SHA-256.');
    }
    return { id: row.id, body };
  }

  app.get(endpoint, { config: { access }, schema: { tags: ['anvil'], params: Params, querystring: Query } }, async (req, reply) => {
    const { body } = await verify(req, req.query.project_id, req.params.sha256);
    return reply.header('Cache-Control', 'no-store').header('X-ADI-Content-SHA256', req.params.sha256).type('application/json').send(jcs(body));
  });

  app.get(`${endpoint}/template-proposal`, { config: { access }, schema: { tags: ['anvil'], params: Params, querystring: Query } }, async (req, reply) => {
    const { id, body } = await verify(req, req.query.project_id, req.params.sha256);
    if (!body.project_values) throw notFound('Fixture catalogue proposal not found');
    const binding = await db.projectStudioBindingEvent.findFirst({
      where: { clientId: tenantId, projectId: body.project_id, bundleSha256: body.bundle_sha256, state: 'review_only', project: { testOnly: true } },
      orderBy: { sequence: 'desc' },
      select: { templateId: true },
    });
    if (!binding) throw notFound('Fixture catalogue proposal not found');
    const pin = await db.studioTemplateRelease.findFirst({
      where: { templateId: binding.templateId, clientId: tenantId, bundleSha256: body.bundle_sha256 },
      include: { template: true },
    });
    if (!pin) throw notFound('Fixture catalogue proposal not found');
    const projected = {
      schema_version: 'adi.forge.fixture-template-proposal.v1',
      project_id: body.project_id,
      fixture_approval_sha256: req.params.sha256,
      ...fixtureApprover,
      ...studioProposalData(id, pin.template, pin),
      qualification: 'fixture_only',
    };
    return reply.header('Cache-Control', 'no-store').header('X-ADI-Content-SHA256', jcsSha256(projected)).type('application/json').send(jcs(projected));
  });

  for (const scope of ['policy_library', 'supplemental_policy_library'] as const) {
    const path = scope.replaceAll('_', '-');
    app.get(`${endpoint}/${path}`, { config: { access }, schema: { tags: ['anvil'], params: Params, querystring: Query } }, async (req, reply) => {
      const { body } = await verify(req, req.query.project_id, req.params.sha256);
      const reference = body[scope];
      if (!reference) throw notFound('Fixture policy library not found');
      const row = await db.policyLibraryExport.findFirst({
        where: { clientId: tenantId, projectId: body.project_id, revision: reference.revision, bytesSha256: reference.sha256 },
      });
      if (!row) throw notFound('Fixture policy library not found');
      const invalid = () => new AppError(409, 'FIXTURE_POLICY_HASH_MISMATCH', 'The fixture library did not match its pinned scope and SHA-256.');
      let json: unknown;
      try {
        json = JSON.parse(row.bytes);
      } catch {
        throw invalid();
      }
      const published = FixturePolicyIdentity.safeParse(json).data;
      if (sha256(row.bytes) !== reference.sha256 || published?.export.project_id !== row.projectId || published.export.library_revision !== row.revision) {
        throw invalid();
      }
      return reply.header('Cache-Control', 'no-store').header('X-ADI-Content-SHA256', reference.sha256).type('application/json').send(row.bytes);
    });
  }

  app.get(`${endpoint}/project-values`, { config: { access }, schema: { tags: ['anvil'], params: Params, querystring: Query } }, async (req, reply) => {
    const { body } = await verify(req, req.query.project_id, req.params.sha256);
    const reference = body.project_values;
    if (!reference) throw notFound('Fixture project values not found');
    const row = await db.projectValuesRevision.findFirst({
      where: { clientId: tenantId, projectId: body.project_id, revision: reference.revision, sha256: reference.sha256 },
      include: { release: { select: { bundleSha256: true } } },
    });
    if (!row) throw notFound('Fixture project values not found');
    const projection = fixtureValuesProjection(body, row);
    if (!projection) throw new AppError(409, 'FIXTURE_VALUES_HASH_MISMATCH', 'The fixture project values did not match their pinned scope and SHA-256.');
    return reply.header('Cache-Control', 'no-store').header('X-ADI-Content-SHA256', reference.sha256).type('application/json').send(jcs(projection));
  });
};
