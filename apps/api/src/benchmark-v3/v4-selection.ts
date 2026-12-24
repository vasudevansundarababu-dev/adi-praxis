import type { Tx } from '../db';
import { AppError, badRequest } from '../lib/errors';

export const v4Required = () => new AppError(409, 'STUDIO_V4_REQUIRED', 'Choose a published Studio V4 template release. Pre-V4 releases cannot be selected.');

export const latestRetirement = {
  where: { retired: { not: null } },
  orderBy: { seq: 'desc' as const },
  take: 1,
  select: { retired: true },
};

export async function requireSelectableV4(tx: Tx, templateId: string, clientId: string) {
  // Use the same lock as Studio fit delivery so a selection and retirement cannot cross in flight.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`studio-fit:${templateId}`}))`;
  const release = await tx.studioV4Release.findFirst({
    where: { templateId, clientId },
    include: { publication: true, template: { select: { status: true } }, fitStatuses: latestRetirement },
  });
  if (!release) throw v4Required();
  if (!release.publication || release.template.status !== 'PUBLISHED') {
    throw badRequest('Choose a published Studio V4 template release.');
  }
  if (release.fitStatuses[0]?.retired) {
    throw new AppError(409, 'TEMPLATE_RETIRED', 'This template version is retired. Choose another Studio V4 release.');
  }
  return release;
}
