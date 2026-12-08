import type { Actor } from '../auth/actor';
import { delegatedPilotGrant, delegatedPilotTarget, type PilotGrantConfig } from '../auth/delegated-pilot';
import type { Db, Tx } from '../db';
import { AppError } from '../lib/errors';
import { anvilReadiness } from '../routes/anvil-templates';
import { projectBindingOf } from './project-review-binding';

export async function validateDelegatedPilotProject(
  db: Db | Tx,
  config: PilotGrantConfig,
  actor: Actor,
  project: { id: string; templateId: string; clientId: string },
) {
  const refused = () => new AppError(403, 'DELEGATED_PILOT_REFUSED', 'The delegated pilot grant does not cover this project binding.');
  if (project.clientId !== config.tenant_id) throw refused();
  const [release, binding, owner] = await Promise.all([
    db.studioTemplateRelease.findUnique({ where: { templateId: project.templateId }, include: { template: true } }),
    projectBindingOf(db, project.id, project.clientId),
    db.user.findFirst({ where: { id: config.owner_id, clientId: config.tenant_id }, select: { id: true, clientId: true, roles: true, status: true } }),
  ]);
  // The request hook already established local transport and the feature flag. Check the owner and expiry again before mutation.
  delegatedPilotGrant({ config, actor, owner, enabled: true, local: true, ip: '127.0.0.1' });
  if (!release || release.clientId !== project.clientId || release.template.status === 'ARCHIVED' ||
      !delegatedPilotTarget(config, { projectId: project.id, family: release.templateKey, bundleSha256: release.bundleSha256 }) ||
      (binding && (binding.templateId !== release.templateId || binding.bundleSha256 !== release.bundleSha256))) {
    throw refused();
  }
  if (binding?.state !== 'review_only') {
    const current = await anvilReadiness(db, release.template);
    if (!current.anvilReady || current.versionHash !== release.templateSha256) throw refused();
  }
  return release;
}
