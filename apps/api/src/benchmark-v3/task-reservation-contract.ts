import { z } from 'zod';

const Digest = z.string().regex(/^[0-9a-f]{64}$/);

const Scope = z.object({
  family: z.enum(['aml-uc1', 'aml-uc2', 'aml-uc3', 'aml-uc4', 'kyc-k1', 'kyc-k2']),
  studio_template_version_id: z.string().uuid(),
  template_sha256: Digest,
}).strict();

export const TaskReservationRequest = Scope.extend({ sme_user_id: z.string().uuid() }).strict();
export type TaskReservationRequest = z.infer<typeof TaskReservationRequest>;

export const TaskReservationReceipt = Scope.extend({
  schema_version: z.literal('adi.forge.task-reservation.v1'),
  task_id: z.string().uuid(),
  revision: z.literal(1),
  logical_alias: z.string(),
}).strict().refine((value) => value.logical_alias === `ordinary-${value.family}`);
export type TaskReservationReceipt = z.infer<typeof TaskReservationReceipt>;

export const TaskReservationResult = z.object({ sha256: Digest, reservation: TaskReservationReceipt }).strict();
