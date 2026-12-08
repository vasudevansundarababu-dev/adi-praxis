import { z } from 'zod';

const Digest = z.string().regex(/^[0-9a-f]{64}$/);

const Scope = z.object({
  family: z.enum(['aml-uc1', 'aml-uc2', 'aml-uc3', 'aml-uc4', 'kyc-k1', 'kyc-k2']),
  studio_template_version_id: z.string().uuid(),
  template_sha256: Digest,
}).strict();

export const A211Families = z.enum(['aml-uc3', 'aml-uc4', 'kyc-k2']);
export const AdministrativeAssignment = z.object({
  actor_id: z.string().uuid(),
  kind: z.literal('delegated_administrative'),
  independent_sme_review: z.literal('pending'),
}).strict();
export type AdministrativeAssignment = z.infer<typeof AdministrativeAssignment>;

export const TaskReservationRequest = z.union([
  Scope.extend({ sme_user_id: z.string().uuid() }).strict(),
  Scope.extend({ family: A211Families, administrative_actor_id: z.string().uuid() }).strict(),
]);
export type TaskReservationRequest = z.infer<typeof TaskReservationRequest>;

export const TaskReservationReceipt = Scope.extend({
  schema_version: z.literal('adi.forge.task-reservation.v1'),
  task_id: z.string().uuid(),
  revision: z.literal(1),
  logical_alias: z.string(),
}).strict().refine((value) => value.logical_alias === `ordinary-${value.family}`);
export type TaskReservationReceipt = z.infer<typeof TaskReservationReceipt>;

export const TaskReservationResult = z.object({
  sha256: Digest,
  reservation: TaskReservationReceipt,
  administrative_assignment: AdministrativeAssignment.optional(),
}).strict();
