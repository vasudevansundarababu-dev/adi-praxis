import type { Db, Tx } from '../db';
import { snapshotIdsForRecords } from '../policy/task-policy';
import { policyClausesFor } from './clause-export';
import { jcsSha256 } from './jcs';
import { caseSelectorOf, coveredSelectorOf, rlgymProjectId, rlgymTemplateRef } from './rlgym-export';

/**
 * Owner, 27 Nov 2026 ("Yes, approve and build": the KYC Judgment run path): the approved-task export Studio's run
 * coordinator reads, approved-task-export.v1 (Studio contracts/schemas/approved-task-export.v1.schema.json). One task
 * revision as RL Gym received it: the stored authored package (its hash is the task's sha256), the template it was
 * approved under, its case, its frozen policy snapshot and the approved clause versions it cites. Bare package (no
 * envelope); package_sha256 is the RFC 8785 SHA-256 of the package without it. The private part is referenced by hash,
 * never returned.
 */
export const APPROVED_TASK_EXPORT_SCHEMA = 'adi.utility.approved-task-export.v1' as const;

export interface ApprovedTaskExportInputs {
  projectId: string;
  recordId: string;
  task: { taskId: string; revision: number; packageSha256: string };
  template: { lineageId: string; version: number; sha256: string; profileId?: string | null; profileVersion?: number | null; environmentAliases: string[]; evaluators: Record<string, unknown>[] };
  caseSelector: Record<string, unknown>;
  snapshots: { id: string; version: number; contentSha256: string }[];
  /** The stored package (praxis.authored-task-package.v1). */
  pkg: { schema: string; actor: Record<string, unknown>; private: unknown };
  clauses: Record<string, unknown>[];
}

/** Pure: the approved-task-export.v1 package from its parts (the unit test drives it). */
export function assembleApprovedTaskExport(i: ApprovedTaskExportInputs): Record<string, unknown> {
  const body: Record<string, unknown> = {
    schema_version: APPROVED_TASK_EXPORT_SCHEMA,
    export_format: i.pkg.schema,
    project_id: rlgymProjectId(i.projectId),
    approved_record_id: i.recordId,
    task: { task_id: i.task.taskId, revision: i.task.revision, sha256: i.task.packageSha256 },
    template: {
      praxis_lineage_id: i.template.lineageId,
      version: i.template.version,
      sha256: i.template.sha256,
      ...(i.template.profileId ? { profile_id: i.template.profileId } : {}),
      ...(Number.isInteger(i.template.profileVersion) && (i.template.profileVersion as number) >= 1 ? { profile_version: i.template.profileVersion } : {}),
    },
    case_selector: i.caseSelector,
    ...(i.template.environmentAliases.length ? { environment_aliases: i.template.environmentAliases } : {}),
    ...(i.template.evaluators.length ? { evaluator_refs: i.template.evaluators } : {}),
    ...(i.clauses.length ? { policy_clauses: i.clauses } : {}),
    policy_snapshot_refs: i.snapshots.map((s) => ({ id: s.id, version: String(s.version), content_sha256: s.contentSha256 })),
    actor_payload: i.pkg.actor,
    private_payload_ref: { artifact_ref: `forge://packages/${i.task.packageSha256}#private`, sha256: jcsSha256(i.pkg.private ?? null) },
  };
  body.package_sha256 = jcsSha256(body);
  return body;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Loads one task revision of the client's projects and builds its export; null when there is no such approved revision. */
export async function approvedTaskExport(db: Db | Tx, clientId: string, taskId: string, revision: number): Promise<Record<string, unknown> | null> {
  const row = await db.authoredTaskPackage.findFirst({ where: { clientId, taskInstanceId: taskId, revision } });
  if (!row) return null;
  const record = await db.approvedTaskRecord.findFirst({ where: { id: row.recordId, clientId } });
  if (!record) return null;
  const template = await db.template.findUnique({ where: { id: record.templateId } });
  if (!template) return null;
  const pkg = JSON.parse(row.content) as { schema: string; actor?: Record<string, unknown>; private?: Record<string, unknown>; form?: { profile_id?: unknown; version?: unknown } };
  const edgeCase = typeof pkg.private?.edge_case === 'string' ? pkg.private.edge_case : null;
  const selector = coveredSelectorOf(template, record, edgeCase, []) ?? caseSelectorOf(record, edgeCase, []) ?? {};
  // The template identity RL Gym holds for this version (its qualification receipt); its spec hash otherwise.
  const ref = await rlgymTemplateRef(db, template);
  const exec = isObj((template.anvilSpec as { execution?: unknown } | null)?.execution) ? ((template.anvilSpec as { execution: Record<string, unknown> }).execution) : {};
  const envs = Array.isArray(exec.environments) ? exec.environments.filter(isObj) : [];
  const evaluators = Array.isArray(exec.evaluators) ? exec.evaluators.filter(isObj) : [];
  const snapIds = record.reviewDecisionAt ? await snapshotIdsForRecords(db, [{ id: record.id, taskInstanceId: record.taskInstanceId, reviewDecisionAt: record.reviewDecisionAt }]) : new Map<string, string>();
  const snapId = snapIds.get(record.id);
  const snap = snapId ? await db.taskPolicySnapshot.findUnique({ where: { id: snapId } }) : null;
  const clauses = (await policyClausesFor(db, record)).map((c) => c.entry);
  return assembleApprovedTaskExport({
    projectId: row.projectId,
    recordId: record.id,
    task: { taskId, revision, packageSha256: row.packageSha256 },
    template: {
      lineageId: template.lineageId,
      version: template.version,
      sha256: ref?.specSha256 ?? jcsSha256(template.anvilSpec ?? null),
      profileId: typeof pkg.form?.profile_id === 'string' ? pkg.form.profile_id : null,
      profileVersion: typeof pkg.form?.version === 'number' ? pkg.form.version : null,
      environmentAliases: envs.map((e) => String(e.alias ?? '')).filter(Boolean),
      evaluators,
    },
    caseSelector: selector,
    snapshots: snap ? [{ id: snap.id, version: snap.version, contentSha256: snap.digest }] : [],
    pkg: { schema: pkg.schema, actor: pkg.actor ?? {}, private: pkg.private ?? null },
    clauses,
  });
}
