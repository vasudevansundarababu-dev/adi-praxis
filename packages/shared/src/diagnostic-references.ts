import { z } from 'zod';

const Id = z.string().trim().min(1).max(128);
const Terms = z.array(z.string().trim().min(1).max(200)).min(1).max(32);
const Reference = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('exact_integer'), trigger_check_id: Id, expected_integer: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }).strict(),
  z.object({ kind: z.literal('grounded_transaction'), alert_id: Id, account_id: Id,
    transaction_ids: z.array(Id).min(1).max(1_000).refine((ids) => new Set(ids).size === ids.length) }).strict(),
  z.object({ kind: z.literal('targeted_clarification'), gap_terms: Terms, proof_terms: Terms, hold_decision: Id.optional() }).strict(),
  z.object({ kind: z.literal('closure_receipt'), queue_id: Id }).strict(),
]);

/** Grader-only data. Never include it in task content, scripts, coverage or a response DTO. */
export const DiagnosticReferences = z.record(z.string().regex(/^diag-[a-z0-9-]{1,100}$/), Reference)
  .refine((refs) => Object.keys(refs).length > 0 && Object.keys(refs).length <= 100);
export type DiagnosticReferences = z.infer<typeof DiagnosticReferences>;

export const CaseDiagnosticReferences = z.record(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/), DiagnosticReferences);

export const referenceGraderKind = {
  exact_integer: 'field_match',
  grounded_transaction: 'evidence',
  targeted_clarification: 'trace',
  closure_receipt: 'state',
} as const;
