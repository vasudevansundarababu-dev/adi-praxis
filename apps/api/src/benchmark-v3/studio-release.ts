import type { StudioTemplateRelease, Template } from '@prisma/client';
import type { StudioReleaseReference } from '@praxis/shared';
import { z } from 'zod';
import type { TaskReservationReceipt } from './task-reservation-contract';
import { jcsSha256 } from '../anvil/jcs';
import type { StudioClient } from '../anvil/studio-client';
import type { Tx } from '../db';
import { AppError } from '../lib/errors';
import type { AuditInput } from '../platform/audit';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const MetricProtocolRef = z.object({ sha256: Hash }).strict();
const TemplateIdentity = z.object({
  key: z.string().min(1),
  version: z.union([z.number().int().positive(), z.string().min(1)]),
  sha256: Hash,
}).strict();

const BundleIdentity = z.object({
  template: TemplateIdentity,
  metric_protocol_ref: MetricProtocolRef,
  release_gate_results: z.array(z.object({ blocking: z.boolean() })),
});
const ProtocolIdentity = z.object({
  schema_id: z.literal('rlgym.enterprise-metrics.v1'),
  studio_evidence_sha256: Hash,
});

export function isStudioReleaseReference(body: Record<string, unknown>) {
  return 'bundle_sha256' in body || 'metric_protocol_ref' in body;
}

export async function verifyStudioRelease(
  studio: StudioClient | null, ref: StudioReleaseReference, reviewOnly = false, reservation?: TaskReservationReceipt,
) {
  if (!studio) throw new AppError(503, 'STUDIO_NOT_CONNECTED', 'The Studio release could not be fetched.');
  const bundle = await studio.readCompiledBundle(ref.bundle_sha256);
  if (!bundle.ok) throw new AppError(503, 'STUDIO_BUNDLE_UNAVAILABLE', 'The pinned Studio bundle could not be fetched.');
  const checked = BundleIdentity.safeParse(bundle.data);
  // A-22/A-23: the exact envelope projection excludes the protocol reference and the digest itself.
  const { metric_protocol_ref: _protocolRef, bundle_sha256: _bundleDigest, ...identity } = bundle.data;
  if (!checked.success || jcsSha256(identity) !== ref.bundle_sha256 ||
    checked.data.metric_protocol_ref.sha256 !== ref.metric_protocol_ref.sha256) {
    throw new AppError(422, 'STUDIO_BUNDLE_MISMATCH', 'The Studio bundle does not match its pinned identity.');
  }
  if (!reviewOnly && checked.data.release_gate_results.some((issue) => issue.blocking)) {
    throw new AppError(409, 'STUDIO_RELEASE_BLOCKED', 'The Studio bundle has an unresolved release gate.');
  }
  const protocol = await studio.readMetricProtocol(ref.metric_protocol_ref.sha256);
  if (!protocol.ok) throw new AppError(503, 'STUDIO_PROTOCOL_UNAVAILABLE', 'The pinned Studio metric protocol could not be fetched.');
  const protocolIdentity = ProtocolIdentity.safeParse(protocol.data);
  if (!protocolIdentity.success || jcsSha256(protocol.data) !== ref.metric_protocol_ref.sha256 ||
    protocolIdentity.data.studio_evidence_sha256 !== ref.bundle_sha256) {
    throw new AppError(422, 'STUDIO_PROTOCOL_MISMATCH', 'The Studio metric protocol does not match the bundle and protocol pins.');
  }
  if (reservation) {
    const rows = z.object({
      cases: z.array(z.object({ task_id: z.string().uuid(), revision: z.number().int().positive(), case_id: z.string().min(1) })).min(1),
    }).safeParse(protocol.data);
    const template = checked.data.template;
    if (!rows.success || reservation.studio_template_version_id !== ref.template_version_id ||
        reservation.template_sha256 !== template.sha256 || reservation.family !== template.key ||
        new Set(rows.data.cases.map((row) => row.case_id)).size !== rows.data.cases.length ||
        rows.data.cases.some((row) => row.task_id !== reservation.task_id || row.revision !== reservation.revision)) {
      throw new AppError(409, 'TASK_RESERVATION_MISMATCH', 'The signed Studio protocol does not match the reserved task and revision.');
    }
  }
  return checked.data.template;
}

type ReleaseActor = { clientId: string; apiClientId: string };

export async function ensureStudioReleasePin(
  tx: Tx,
  clientId: string,
  ref: StudioReleaseReference,
  identity: Awaited<ReturnType<typeof verifyStudioRelease>>,
) {
  const templateVersion = String(identity.version);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`studio-template:${clientId}:${identity.key}`}))`;
  const registered = await tx.studioTemplateRelease.findFirst({
    where: {
      clientId,
      OR: [
        { studioTemplateVersionId: ref.template_version_id },
        { templateKey: identity.key, templateVersion },
      ],
    },
    include: { template: true },
  });
  if (registered) {
    if (registered.studioTemplateVersionId !== ref.template_version_id || registered.templateKey !== identity.key ||
      registered.templateVersion !== templateVersion || registered.templateSha256 !== identity.sha256 ||
      registered.bundleSha256 !== ref.bundle_sha256 || registered.metricProtocolSha256 !== ref.metric_protocol_ref.sha256) {
      throw new AppError(409, 'STUDIO_RELEASE_FROZEN', 'This Studio template version already has a different release pin.');
    }
    return { template: registered.template, release: registered };
  }
  const predecessor = await tx.studioTemplateRelease.findFirst({
    where: { clientId, templateKey: identity.key },
    orderBy: { template: { version: 'desc' } },
    select: { template: { select: { lineageId: true, version: true } } },
  });
  const domain = await tx.domain.upsert({
    where: { clientId_name: { clientId, name: 'Benchmark v3' } },
    update: {},
    create: { clientId, name: 'Benchmark v3' },
  });
  const lineageId = predecessor?.template.lineageId ?? crypto.randomUUID();
  const template = await tx.template.create({
    data: {
      clientId, domainId: domain.id, lineageId, version: (predecessor?.template.version ?? 0) + 1,
      workflowName: identity.key, taskModes: ['AUTHORING'], skills: [], status: 'DRAFT',
      anvilSpec: { requirement: { utility_template: { schema_version: 'adi.utility.template.v3', template_sha256: identity.sha256 } } },
    },
  });
  const release = await tx.studioTemplateRelease.create({
    data: {
      templateId: template.id, clientId, studioTemplateVersionId: ref.template_version_id, templateKey: identity.key,
      templateVersion, templateSha256: identity.sha256, bundleSha256: ref.bundle_sha256,
      metricProtocolSha256: ref.metric_protocol_ref.sha256,
    },
  });
  return { template, release };
}

export async function storeStudioRelease(
  tx: Tx,
  actor: ReleaseActor,
  ref: StudioReleaseReference,
  identity: Awaited<ReturnType<typeof verifyStudioRelease>>,
  audit: (entry: AuditInput) => Promise<void>,
) {
  const { clientId, apiClientId } = actor;
  const { template: draft, release } = await ensureStudioReleasePin(tx, clientId, ref, identity);
  const existing = await tx.templateProposal.findFirst({ where: { clientId, templateId: draft.id } });
  if (existing) {
    await audit({ entityType: 'TemplateProposal', entityId: existing.id, action: 'template_proposal.studio_release_reused', after: { bundleSha256: ref.bundle_sha256 } });
    return { proposal: existing, template: draft, release, created: false };
  }
  const template = await tx.template.update({ where: { id: draft.id }, data: { status: 'PUBLISHED', publishedAt: new Date() } });
  const proposal = await tx.templateProposal.create({
    data: {
      clientId, apiClientId, requirementId: identity.key, profileId: identity.key, templateId: template.id,
      spec: ref, specSha256: jcsSha256(ref),
    },
  });
  await audit({
    entityType: 'TemplateProposal', entityId: proposal.id, action: 'template_proposal.studio_release_registered',
    after: { templateId: template.id, studioTemplateVersionId: ref.template_version_id, templateSha256: identity.sha256, bundleSha256: ref.bundle_sha256 },
  });
  return { proposal, template, release, created: true };
}

export function studioProposalData(proposalId: string, template: Template, pin: StudioTemplateRelease) {
  return {
    proposal_id: proposalId,
    template_id: template.lineageId,
    version: template.version,
    template_version_id: template.id,
    studio_template_version_id: pin.studioTemplateVersionId,
    anvil_template_key: pin.templateKey,
    bundle_sha256: pin.bundleSha256,
    metric_protocol_ref: { sha256: pin.metricProtocolSha256 },
    template_sha256: pin.templateSha256,
    template_version_hash: pin.templateSha256,
    publication_status: 'published',
    status: 'published',
  };
}
