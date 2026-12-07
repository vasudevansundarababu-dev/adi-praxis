import type { Prisma } from '@prisma/client';
import type { Db, Tx } from '../db';
import { AppError, notFound } from '../lib/errors';
import { requireUnarchived } from './archive';
import { projectBindingOf } from './project-review-binding';

type ScopedTask = {
  id: string;
  clientId: string;
  projectId: string;
  status: string;
  reworkCount: number;
  input: Prisma.JsonValue;
  project: { templateId: string; status: string; template: { status: string } };
};
type Sme = { clientId: string; smeUserId: string };

export async function studioTaskScope(db: Db | Tx, task: ScopedTask, actor: Sme) {
  if (task.clientId !== actor.clientId) throw notFound('Task not found');
  requireUnarchived(task.project);
  const pin = await db.studioTemplateRelease.findUnique({ where: { templateId: task.project.templateId } });
  if (!pin || pin.clientId !== actor.clientId) throw new AppError(409, 'STUDIO_TEMPLATE_PIN_MISSING', 'The task’s Studio bundle has not been pinned.');
  const binding = await projectBindingOf(db, task.projectId, actor.clientId);
  const reviewBundle = (task.input as { studio_review_bundle_sha256?: string } | null)?.studio_review_bundle_sha256;
  const approved = binding?.smeUserIds.includes(actor.smeUserId) === true;
  const reviewOnly = binding?.state === 'review_only';
  if (reviewOnly && (!approved || reviewBundle !== pin.bundleSha256)) throw notFound('Task not found');
  if (reviewBundle && (reviewBundle !== pin.bundleSha256 || !approved)) throw notFound('Task not found');
  // The signed review-only submission stays frozen on qualification. An explicit
  // rework transition opens the same assigned task for a new immutable submission.
  const rework = task.reworkCount > 0 && ['REWORK', 'IN_PROGRESS'].includes(task.status);
  return { pin, reviewOnly, readOnly: !!reviewBundle && !reviewOnly && !rework };
}
