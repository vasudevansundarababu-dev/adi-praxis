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
  authored: StudioTaskDraft,
}).strict();
