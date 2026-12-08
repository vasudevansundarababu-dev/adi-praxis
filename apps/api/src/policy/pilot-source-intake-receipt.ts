import { readDelegatedApprovalProof } from '../auth/delegated-pilot';
import type { Db, Tx } from '../db';
import { AppError } from '../lib/errors';

export const POLICY_SOURCE_INTAKE_SCOPE = 'authoring.policy_source.intake';
export const POLICY_WORKBOOK_INTAKE_SCOPE = 'authoring.policy_workbook.intake';

type ReceiptScope = {
  clientId: string;
  actorId: string;
  delegatedBy: string;
  projectId: string;
  bundleSha256: string;
  family: string;
};
type SourceReceiptPin = {
  source_intake_sha256: string;
  raw_sha256: string;
  text_sha256: string;
} | {
  workbook_source_sha256: string;
  text_sha256: string;
};

export async function readPilotSourceReceipt(db: Db | Tx, scope: ReceiptScope, pin: SourceReceiptPin) {
  const workbook = 'workbook_source_sha256' in pin;
  const action = workbook ? 'policy.pilot_workbook_normalized' : 'policy.pilot_source_ingested';
  const records = await db.auditEvent.findMany({ where: {
    clientId: scope.clientId, actorId: scope.actorId, entityType: 'PolicyDocumentVersion', action, AND: [
      { after: { path: ['project_id'], equals: scope.projectId } },
      { after: { path: ['bundle_sha256'], equals: scope.bundleSha256 } },
      ...(workbook ? [
        { after: { path: ['original_sha256'], equals: pin.workbook_source_sha256 } },
        { after: { path: ['derivative_sha256'], equals: pin.text_sha256 } },
      ] : [
        { after: { path: ['family'], equals: scope.family } },
        { after: { path: ['intake_sha256'], equals: pin.source_intake_sha256 } },
        { after: { path: ['raw_sha256'], equals: pin.raw_sha256 } },
        { after: { path: ['text_sha256'], equals: pin.text_sha256 } },
      ]),
    ],
  }, select: { entityId: true, after: true }, take: 2 });
  const record = records.length === 1 ? records[0] : null;
  const after = record?.after as { approval_provenance?: unknown } | null;
  const provenance = readDelegatedApprovalProof(after?.approval_provenance, workbook ? POLICY_WORKBOOK_INTAKE_SCOPE : POLICY_SOURCE_INTAKE_SCOPE);
  if (!record?.entityId || provenance?.delegated_by !== scope.delegatedBy) {
    throw new AppError(409, 'POLICY_SOURCE_INTAKE_PIN_MISMATCH', 'The exact same-bundle native policy source intake could not be resolved.');
  }
  return { document_version_id: record.entityId, approval_provenance: provenance };
}
