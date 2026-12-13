import type { Prisma, Project } from '@prisma/client';
import { ProjectDemographics, type ProjectDemographic } from '@praxis/shared';
import type { Db, Tx } from '../db';

export const latestDemographics = (db: Db | Tx, projectId: string) =>
  db.projectDemographicsRevision.findFirst({ where: { projectId }, orderBy: { revision: 'desc' } });

export function projectDemographics(row?: { criteria: Prisma.JsonValue } | null): ProjectDemographic[] {
  return row ? ProjectDemographics.parse(row.criteria) : [];
}

export const demographicProfileLines = (criteria: ProjectDemographic[]) => criteria.map((criterion) => ({
  key: `project:${criterion.id}`,
  label: criterion.label,
  text: criterion.requirement,
  required: criterion.required,
  manualReview: true as const,
}));

export async function canEditProjectDemographics(db: Db | Tx, p: Pick<Project, 'id' | 'status'>) {
  if (p.status !== 'DRAFT' && p.status !== 'READY_FOR_STAFFING' && p.status !== 'STAFFING') return false;
  const [assignment, assignedTask, placedPerson] = await Promise.all([
    db.projectAssignment.findFirst({ where: { projectId: p.id }, select: { id: true } }),
    db.taskInstance.findFirst({ where: { projectId: p.id, OR: [{ assignedAt: { not: null } }, { reviewerSmeUserId: { not: null } }] }, select: { id: true } }),
    db.sourcedPerson.findFirst({ where: { projectId: p.id, assignedAt: { not: null } }, select: { id: true } }),
  ]);
  return !assignment && !assignedTask && !placedPerson;
}
