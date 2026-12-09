import type { StudioCoverageRead } from './coverage-rows';
import { z } from 'zod';

const Id = z.string().trim().min(1).max(200);
const Text = z.string().trim().min(1).max(5000);

export const StudioTaskDraft = z.object({
  title: z.string().trim().min(1).max(200),
  scenario: Text,
  type_sections: z.array(z.object({
    type: Id,
    recognise: Text,
    decision_rule: Text,
  }).strict()).max(100),
  procedure_rows: z.array(z.object({
    check: Id,
    clause: Id,
    needs_first: z.array(Id).max(100),
    result_type: Id,
  }).strict()).max(1000),
  human_reviews: z.array(z.object({
    role: Id,
    before_action: Id,
    evidence_package: z.array(Id).max(100),
  }).strict()).max(100),
  coverage: z.array(Id).max(1000),
}).strict();
export type StudioTaskDraft = z.infer<typeof StudioTaskDraft>;

export const StudioTaskSubmission = z.object({
  bundle_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  coverage_rows_sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  authored: StudioTaskDraft,
}).strict();

export const StudioTaskPatch = StudioTaskDraft.partial();

const AuthoringView = z.object({
  bundle_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  common: z.array(z.object({ id: Id, text: Text }).strict()),
  types: z.array(Id),
  output: z.array(z.object({ name: Id, description: Text }).strict()),
}).strict();

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
export const StudioValidationReceipt = z.object({ receipt_sha256: Hash, bundle_sha256: Hash, rows_sha256: Hash }).strict();

const CompileResult = z.object({
  issues: z.array(z.object({
    code: Id, path: z.string(), message: z.string(), blocking: z.boolean(),
    owner: Id, action: z.string(), evidence: z.unknown().optional(),
  }).passthrough()),
  receipt: StudioValidationReceipt,
}).strict();

export type StudioProcedureRows = StudioTaskDraft['procedure_rows'];

export type StudioTaskAuthoring = {
  view: (bundleSha256: string) => Promise<unknown>;
  coverageRows?: (bundleSha256: string) => Promise<StudioCoverageRead | null>;
  compile: (bundleSha256: string, request: { rows_sha256: string; rows: StudioProcedureRows }) => Promise<unknown>;
  proposeCommon?: (request: { bundle_sha256: string; task_id: string; common_id: string; proposed_text: string; rationale: string }, idempotencyKey: string) => Promise<unknown>;
};

export const StudioCommonProposal = z.object({
  common_id: Id,
  proposed_text: Text,
  rationale: Text,
}).strict();

export function studioAuthoringView(value: unknown) {
  return AuthoringView.safeParse(value).data ?? null;
}

export function studioCompileResult(value: unknown) {
  return CompileResult.safeParse(value).data ?? null;
}

export function studioDraftProblems(authored: StudioTaskDraft) {
  const all = new Set(authored.procedure_rows.map((row) => row.check));
  const seen = new Set<string>();
  const duplicates: string[] = [];
  const invalidNeeds: string[] = [];
  for (const row of authored.procedure_rows) {
    if (seen.has(row.check)) duplicates.push(row.check);
    for (const key of row.needs_first) if (!seen.has(key)) invalidNeeds.push(`${row.check} requires ${key} first`);
    seen.add(row.check);
  }
  return [
    ...duplicates.map((check) => ({ path: 'procedure_rows', message: `Repeated procedure check ${check}.`, blocking: true })),
    ...invalidNeeds.map((message) => ({ path: 'procedure_rows', message, blocking: true })),
    ...(!all.size ? [{ path: 'procedure_rows', message: 'Add at least one procedure check.', blocking: true }] : []),
  ];
}
