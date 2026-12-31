import { isStudioTemplateV3 } from './studio-template';
import type { FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { projectIdFromRlGym } from '../anvil/project-ids';
import type { Db } from '../db';
import { AppError } from '../lib/errors';

export function isArchived(project: { status: string; template?: { status: string } }) {
  return project.status === 'ARCHIVED' || project.template?.status === 'ARCHIVED';
}

export function requireUnarchived(record: { status: string; template?: { status: string } }) {
  if (isArchived(record)) throw new AppError(409, 'ARCHIVED_SCHEMA', 'This item is archived and can only be viewed.');
}

const archivedProject = {
  OR: [{ status: 'ARCHIVED' }, { template: { status: 'ARCHIVED' } }],
} satisfies Prisma.ProjectWhereInput;

export async function guardArchiveWrite(db: Db, req: FastifyRequest) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  const route = req.routeOptions.url ?? '';
  const params = req.params as { id?: string; projectId?: string; taskId?: string } | undefined;
  const actor = req.actor;
  const candidate = req.candidate;
  const service = req.apiClient;
  const clientId = actor?.clientId ?? candidate?.clientId ?? service?.clientId;
  if (!clientId || !params) return;

  // The lifecycle command checks cancellation, ownership and kept references in its own transaction.
  if (req.method === 'DELETE' && route === '/api/v1/projects/:id' && actor?.roles.includes('ADMIN')) return;

  if (route.startsWith('/api/v1/templates/:id') && params.id && actor) {
    const template = await db.template.findFirst({ where: { id: params.id, clientId }, select: { status: true, anvilSpec: true } });
    if (template) {
      requireUnarchived(template);
      if (isStudioTemplateV3(template)) throw new AppError(409, 'STUDIO_TEMPLATE_READ_ONLY', 'Studio owns changes to this template version.');
    }
    return;
  }

  const scope = actor && !actor.roles.includes('ADMIN') ? {
    OR: [{ ownerId: actor.userId }, { reviewers: { some: { userId: actor.userId } } }],
  } : {};
  if (/^\/api\/v1\/(?:legacy\/)?projects\/:(?:id|projectId)(?:\/|$)/.test(route) && (actor || service)) {
    const ref = params.id ?? params.projectId;
    const id = ref ? projectIdFromRlGym(ref) : null;
    if (!id) return;
    const project = await db.project.findFirst({
      where: { id, clientId, AND: [scope, archivedProject] },
      select: { status: true, template: { select: { status: true } } },
    });
    if (project) requireUnarchived(project);
    return;
  }

  if (route === '/api/v1/dataset/records/:id/corrections' && actor && params.id) {
    const record = await db.approvedTaskRecord.findFirst({
      where: { id: params.id, clientId, taskInstance: { project: archivedProject } },
      select: { taskInstance: { select: { project: { select: { status: true, template: { select: { status: true } } } } } } },
    });
    if (record) requireUnarchived(record.taskInstance.project);
    return;
  }

  if (route.startsWith('/api/v1/generations/:id/') && actor && params.id) {
    const run = await db.compilerGenerationRun.findFirst({
      where: { id: params.id, clientId, template: { status: 'ARCHIVED' } },
      select: { template: { select: { status: true } } },
    });
    if (run) requireUnarchived(run.template);
    return;
  }

  if (route === '/api/v1/me/projects/:id/tasks/next' && candidate && params.id) {
    const project = await db.project.findFirst({
      where: {
        id: params.id,
        clientId,
        AND: [archivedProject, {
          OR: [
            { assignments: { some: { releasedAt: null, candidate: { smeUserId: candidate.smeUserId } } } },
            { tasks: { some: { assignedTo: { smeUserId: candidate.smeUserId } } } },
          ],
        }],
      },
      select: { status: true, template: { select: { status: true } } },
    });
    if (project) requireUnarchived(project);
    return;
  }

  const candidateTask = candidate && route.startsWith('/api/v1/me/tasks/:id') ? params.id : undefined;
  const candidateReview = candidate && route.startsWith('/api/v1/me/reviews/:taskId') ? params.taskId : undefined;
  const staffReview = actor && route.startsWith('/api/v1/review/tasks/:id') ? params.id : undefined;
  const staffPolicy = actor && route.startsWith('/api/v1/tasks/:taskId/policy/') ? params.taskId : undefined;
  const taskId = candidateTask ?? candidateReview ?? staffReview ?? staffPolicy;
  if (!taskId) return;
  const task = await db.taskInstance.findFirst({
    where: {
      id: taskId,
      clientId,
      project: { AND: [scope, archivedProject] },
      ...(candidateTask && candidate ? { assignedTo: { smeUserId: candidate.smeUserId } } : {}),
      ...(candidateReview && candidate ? { reviewerSmeUserId: candidate.smeUserId } : {}),
    },
    select: { project: { select: { status: true, template: { select: { status: true } } } } },
  });
  if (task) requireUnarchived(task.project);
}
