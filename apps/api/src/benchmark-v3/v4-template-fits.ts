import type { Db, Tx } from '../db';

type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
export type TemplateFit = { id: string; key: string; version: number };

/**
 * The environment versions a published release fits (owner, 20 Dec 2026): the release's frozen fits, plus the
 * environments Studio later reported as covered (`later_covered` in its newest fit status), de-duplicated by id.
 * Releases made before Studio sent fits at release time carry no frozen fits, so the later ones are all they have.
 */
export async function templateFits(db: Db | Tx, pin: { templateId: string; handoff: unknown }, { selectable = false } = {}): Promise<TemplateFit[]> {
  const frozen = record(pin.handoff) && Array.isArray(pin.handoff.fits) ? (pin.handoff.fits as unknown[]).filter(record) : [];
  const status = await db.studioV4FitStatus.findFirst({ where: { templateId: pin.templateId }, orderBy: { seq: 'desc' }, select: { laterCovered: true, fitted: true } });
  const later = Array.isArray(status?.laterCovered) ? (status!.laterCovered as unknown[]).filter(record) : [];
  const retired = new Set<string>();
  if (selectable && Array.isArray(status?.fitted)) {
    for (const fit of status.fitted) {
      if (record(fit) && fit.retired === true && record(fit.environment)) retired.add(String(fit.environment.id));
    }
  }
  const out = new Map<string, TemplateFit>();
  for (const f of [...frozen, ...later]) {
    const id = String(f.id ?? '');
    if (id && !retired.has(id) && !out.has(id)) out.set(id, { id, key: String(f.key ?? ''), version: Number(f.version ?? 0) });
  }
  return [...out.values()];
}
