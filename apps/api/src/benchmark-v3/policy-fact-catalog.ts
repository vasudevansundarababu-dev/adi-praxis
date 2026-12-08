import { FACT_ID, FactCatalog, FactDef } from '@praxis/shared';
import { z } from 'zod';
import { jcs, jcsSha256 } from '../anvil/jcs';
import type { Db, Tx } from '../db';
import { AppError } from '../lib/errors';

const Pack = z.enum(['aml@3', 'aml@4', 'kyc@3']);
const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Path = z.string().regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/).max(500);
const Projection = z.object({
  schema_version: z.literal('studio.policy-fact-projection.v1'),
  bundle_sha256: Hash,
  pack_ref: Pack,
  fields: z.array(FactDef.pick({ type: true, allowed_values: true }).extend({
    path: Path, alias: z.string().regex(FACT_ID), pack_ref: Pack,
  }).strict()).min(1).max(500),
  unsupported_paths: z.array(Path).max(500),
}).strict();

export type PolicyFactProjectionRead = { bytes: string; sha256: string | null };
export type PolicyFactProjectionSource = (bundleSha256: string) => Promise<PolicyFactProjectionRead | null>;

export const PolicyFactCatalogLineage = z.object({
  source_project_id: z.string().uuid(), catalog_id: FactCatalog.shape.catalog_id,
  version: z.number().int().positive(), catalog_sha256: Hash,
}).strict();
export type PolicyFactCatalogLineage = z.infer<typeof PolicyFactCatalogLineage>;
export const POLICY_FACT_CATALOG_SCOPE = 'authoring.policy_fact_catalog.bind';

export async function archivedPolicyFactCatalog(tx: Db | Tx, clientId: string, lineage: PolicyFactCatalogLineage) {
  const archived = await tx.project.findFirst({ where: { id: lineage.source_project_id, clientId, status: 'ARCHIVED', testOnly: false }, select: { id: true } });
  const rows = archived && await tx.projectFactCatalog.findMany({ where: {
    projectId: archived.id, clientId, AND: [
      { catalog: { path: ['catalog_id'], equals: lineage.catalog_id } },
      { catalog: { path: ['version'], equals: lineage.version } },
    ],
  }, select: { catalog: true } });
  const exact = rows && rows.find((row) => jcsSha256(row.catalog) === lineage.catalog_sha256);
  const catalog = exact && FactCatalog.safeParse(exact.catalog).data;
  if (!catalog || jcsSha256(catalog) !== lineage.catalog_sha256) {
    throw new AppError(409, 'POLICY_FACT_CATALOG_LINEAGE_MISMATCH', 'The source catalog did not match the exact archived project, version and digest.');
  }
  return catalog;
}

export function verifiedPolicyFactCatalog(
  bundleSha256: string, family: string, projectionSha256: string, read: PolicyFactProjectionRead | null,
) {
  const mismatch = () => new AppError(409, 'POLICY_FACT_PROJECTION_MISMATCH', 'Studio did not issue this exact typed fact catalog for the compiled bundle.');
  if (!read) throw new AppError(503, 'POLICY_FACT_PROJECTION_UNAVAILABLE', 'The typed Studio fact projection is unavailable.');
  let json: unknown;
  try {
    json = JSON.parse(read.bytes) as unknown;
  } catch {
    throw mismatch();
  }
  const projection = Projection.safeParse(json).data;
  const pack = family === 'aml-uc2' ? 'aml@4' : family.startsWith('aml-') ? 'aml@3' : 'kyc@3';
  if (!projection || read.sha256 !== projectionSha256 || projection.bundle_sha256 !== bundleSha256 ||
      projection.pack_ref !== pack || jcs(projection) !== read.bytes || jcsSha256(projection) !== projectionSha256) throw mismatch();
  const { fields } = projection;
  const paths = [...fields.map((field) => field.path), ...projection.unsupported_paths];
  if (new Set(paths).size !== paths.length || new Set(fields.map((field) => field.alias)).size !== fields.length ||
      fields.some((field) => field.pack_ref !== pack || field.alias !== field.path.replaceAll('.', '__'))) throw mismatch();
  return FactCatalog.parse({
    schema_version: 'adi.utility.fact-catalog.v1', catalog_id: `studio.bundle.${bundleSha256}.facts`, version: 1,
    owner: { kind: 'environment_version', id: bundleSha256 },
    facts: fields.map(({ alias, type, allowed_values, path, pack_ref }) => ({
      id: alias, type, availability: 'case_data', ...(allowed_values ? { allowed_values } : {}),
      source: { studio_field_path: path, pack_ref, bundle_sha256: bundleSha256 },
    })),
  });
}
