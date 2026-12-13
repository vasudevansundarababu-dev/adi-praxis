import type { Prisma, StudioV4Release } from '@prisma/client';
import type { C1ScreenDefinition, C1Template } from '@praxis/screen-parts/definition';
import type { Db, Tx } from '../db';
import { conflict } from '../lib/errors';
import { isHandoff, type Handoff } from './v4-release-contract';
import { carryScreen, reviewDraft, screenFit, type Screen, type ScreenRevision } from './v4-screens';

export const screens = ['sme_task', 'project_setup'] as const;
type Pin = Pick<StudioV4Release, 'templateId' | 'clientId' | 'studioTenant' | 'templateKey' | 'version' | 'handoff'>;
export const asJson = (value: unknown) => value as Prisma.InputJsonValue;

export function screenTemplate(handoff: Handoff): C1Template {
  const { capture, setup_needs } = handoff.compiled.template;
  return { template: handoff.template, capture, setup_needs };
}

function frozenTemplate(pin: Pin) {
  if (!isHandoff(pin.handoff)) throw conflict('The published Studio template could not be verified.');
  return screenTemplate(pin.handoff);
}

export const publishedScreenPin = (db: Db | Tx, templateId: string, clientId: string) =>
  db.studioV4Release.findFirst({ where: { templateId, clientId, publication: { isNot: null } } });

export const latestScreen = (db: Db | Tx, templateId: string, screen: Screen) =>
  db.studioV4ScreenRevision.findFirst({ where: { templateId, screen }, orderBy: { version: 'desc' } });

export const latestDraft = (db: Db | Tx, templateId: string, screen: Screen, baseVersion: number) =>
  db.studioV4ScreenDraft.findFirst({ where: { templateId, screen, baseVersion }, orderBy: { revision: 'desc' } });

const revisionOf = (content: Prisma.JsonValue) => content as unknown as ScreenRevision;

export async function readScreen(db: Db | Tx, pin: Pin, screen: Screen) {
  const template = frozenTemplate(pin);
  const row = await latestScreen(db, pin.templateId, screen);
  if (!row) {
    if (screen === 'project_setup' && !template.setup_needs?.length) return { template, current: null, fit: [] };
    throw conflict('The screen definition is missing for this published version.');
  }
  const current = revisionOf(row.content);
  return { template, current, fit: screenFit(current.definition, template) };
}

export async function readScreenPreview(db: Db | Tx, pin: Pin, screen: Screen) {
  const view = await readScreen(db, pin, screen);
  if (!view.current) return { ...view, draft: null };
  const row = await latestDraft(db, pin.templateId, screen, view.current.definition.version);
  if (!row) return { ...view, draft: null };
  const definition = row.definition as unknown as C1ScreenDefinition;
  const fit = screenFit(definition, view.template);
  return { ...view, draft: { revision: row.revision, definition, review: fit.length ? view.current.review : reviewDraft(view.current, definition) }, fit };
}

export async function storeDefaultScreens(tx: Tx, pin: Pin) {
  const template = frozenTemplate(pin);
  const previous = await tx.studioV4Release.findFirst({
    where: {
      clientId: pin.clientId, studioTenant: pin.studioTenant, templateKey: pin.templateKey,
      version: { lt: pin.version }, publication: { isNot: null },
    },
    orderBy: { version: 'desc' },
  });
  const priorTemplate = previous ? frozenTemplate(previous) : null;
  for (const screen of screens) {
    const old = previous ? await latestScreen(tx, previous.templateId, screen) : null;
    const prior = old && priorTemplate ? { revision: revisionOf(old.content), template: priorTemplate } : undefined;
    const content = carryScreen(template, screen, prior);
    if (!content) continue;
    await tx.studioV4ScreenRevision.createMany({
      data: [{ templateId: pin.templateId, screen, version: 1, content: asJson(content) }],
      skipDuplicates: true,
    });
  }
}
