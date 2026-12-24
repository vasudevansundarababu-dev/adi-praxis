import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020';
import type { StudioV4Release } from '@prisma/client';
import { fromC1SetupNeeds, fromC1Wording, Refused, type C1ProjectWording, type C1ScreenDefinition, type C1SetupNeed } from '@praxis/screen-parts/definition';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import type { Db, Tx } from '../db';
import { AppError, badRequest, conflict } from '../lib/errors';
import { sectionNamed } from './v4-setup-documents';
import { confirmedBrief } from './v4-setup-brief';
import { latestRetirement } from './v4-selection';
import { asJson, publishedScreenPin, readScreen } from './v4-screen-store';
import type { Screen } from './v4-screens';

type ProjectPin = { id: string; clientId: string; templateId: string };
type Stamp = { by: string; name: string; at: string; revision?: number };
type Entry = Stamp & { declaration: string; value: unknown; parts?: Record<string, Stamp> };

const text = z.string().trim().min(1).max(500_000);
// G3g: a Word or PDF section is named by the document's own number or heading; text before the first one has neither.
const section = z.object({ number: z.string().regex(/^\d+(\.\d+)*$/).optional(), heading: z.string().trim().min(1).max(300).optional(), text }).strict();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
/** G3g: the file as uploaded and the text read from it, each kept with its SHA-256. */
const source = z.object({
  format: z.enum(['txt', 'md', 'docx', 'pdf']), mediaType: z.string().max(200), sizeBytes: z.number().int().positive(),
  sha256: hash, storageKey: z.string().max(400), textSha256: hash, textStorageKey: z.string().max(400), uploadedAt: z.string().datetime(),
}).strict();
const unique = (names: (string | undefined)[]) => { const given = names.filter(Boolean).map((n) => n!.toLowerCase()); return new Set(given).size === given.length; };
const document = z.object({
  name: z.string().trim().min(1).max(300),
  sections: z.array(section).min(1).max(1000),
  source: source.optional(),
}).strict().refine((doc) => unique(doc.sections.map((item) => item.number)) && unique(doc.sections.map((item) => item.heading)));
const date = z.string().date();
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const zone = z.string().refine((name) => {
  try { new Intl.DateTimeFormat('en', { timeZone: name }); return true; } catch { return false; }
});

function valueSchema(field: ReturnType<typeof fromC1SetupNeeds>[number], complete: boolean): z.ZodTypeAny {
  const parts = () => z.object(Object.fromEntries((field.parts ?? []).map((part) => [part.id, valueSchema(part, complete)]))).strict();
  switch (field.kind) {
    case 'document': return document;
    case 'record': return complete ? parts() : parts().partial();
    case 'list': return complete ? z.array(parts()).min(1).max(1000) : z.array(parts()).max(1000);
    case 'yes_no': return z.boolean();
    case 'number': return z.number().finite();
    case 'date': return date;
    case 'time': return z.object({ time, zone }).strict();
    case 'date_time': return complete
      ? z.object({ date, time, zone }).strict()
      : z.object({ date: z.union([date, z.literal('')]), time: z.union([time, z.literal('')]), zone }).strict();
    case 'one_of': return z.string().refine((word) => field.choices?.some((choice) => choice.value === word));
    default: return text;
  }
}

export function compatibleEntries(needs: C1SetupNeed[], prior: Record<string, Entry>) {
  return Object.fromEntries(needs.flatMap((need) => {
    const entry = Object.hasOwn(prior, need.id) ? prior[need.id] : undefined;
    return entry?.declaration === jcsSha256(need) ? [[need.id, entry] as const] : [];
  }));
}

export function setupEntries(needs: C1SetupNeed[], values: Record<string, unknown>, prior: Record<string, Entry>, stamp: Stamp, complete: boolean) {
  const byId = new Map(needs.map((need) => [need.id, need]));
  const fields = fromC1SetupNeeds(needs);
  const output = new Map(Object.entries(compatibleEntries(needs, prior)));
  for (const [id, value] of Object.entries(values)) {
    const need = byId.get(id);
    if (!need) throw badRequest(`Unknown setup field "${id}".`);
    if (value === null) { output.delete(id); continue; }
    const field = fields.find((item) => item.id === id)!;
    const parsed = valueSchema(field, complete).safeParse(value);
    if (!parsed.success) throw badRequest(`Check the value for "${id}".`);
    const old = output.get(id);
    if (!old || jcsSha256(old.value) !== jcsSha256(parsed.data)) {
      const parts = field.kind === 'record' ? Object.fromEntries(Object.entries(parsed.data as Record<string, unknown>).map(([part, data]) => {
        const before = (old?.value as Record<string, unknown> | undefined)?.[part];
        const priorStamp = old?.parts?.[part];
        return [part, before !== undefined && priorStamp && jcsSha256(before) === jcsSha256(data) ? priorStamp : stamp];
      })) : undefined;
      output.set(id, { ...stamp, declaration: jcsSha256(need), value: parsed.data, ...(parts ? { parts } : {}) });
    }
  }
  if (complete) {
    for (const field of fields) {
      const value = output.get(field.id)?.value;
      if (!valueSchema(field, true).safeParse(value).success) throw badRequest(`Complete "${field.id}" before confirming setup.`);
      if (byId.get(field.id)?.kind === 'rule') {
        const rule = value as { document: z.infer<typeof document>; section_or_clause: string };
        if (!sectionNamed(rule.document, rule.section_or_clause)) {
          throw badRequest(`Enter a section number or heading from the rule document for "${field.id}", or, where it has neither, the clause's own words.`);
        }
      }
      if (byId.get(field.id)?.kind === 'queue') {
        const backup = (value as { backup_queue: string }).backup_queue;
        const backupName = (output.get(backup)?.value as { queue_name?: string } | undefined)?.queue_name;
        if (backup === field.id || byId.get(backup)?.kind !== 'queue' || !backupName) {
          throw badRequest(`Choose a different project queue as the backup for "${field.id}".`);
        }
      }
    }
  }
  return Object.fromEntries(output);
}

export async function setupView(db: Db | Tx, project: ProjectPin, pin: StudioV4Release) {
  const [view, latest] = await Promise.all([
    readScreen(db, pin, 'project_setup'),
    db.v4ProjectSetupRevision.findFirst({ where: { projectId: project.id }, orderBy: { revision: 'desc' } }),
  ]);
  const needs = view.template.setup_needs ?? [];
  const declaration = jcsSha256([...needs].sort((a, b) => a.id.localeCompare(b.id)));
  const entries = compatibleEntries(needs, (latest?.entries ?? {}) as Record<string, Entry>);
  const confirmed = latest?.confirmed && latest.templateId === pin.templateId && latest.declarationSha256 === declaration
    ? { by: latest.actorName, at: latest.createdAt, templateVersion: pin.version }
    : null;
  const wording = view.current && await wordingView(db, project.id, view.current.definition);
  return {
    model: 'v4' as const, ...view, declaration, revision: latest?.revision ?? 0, entries, confirmed,
    needsSetup: fromC1SetupNeeds(needs).filter((field) => !Object.hasOwn(entries, field.id)
      || !valueSchema(field, true).safeParse(entries[field.id]?.value).success).map((field) => field.id),
    wording: wording?.wording,
  };
}

/** Legacy projects keep their own flow. A V4 assignment uses only this project's current publication. */
export async function assignmentReadiness(db: Db | Tx, project: ProjectPin & { templateVersion: number }) {
  const pin = await publishedScreenPin(db, project.templateId, project.clientId);
  if (!pin) return null;
  const setup = await setupView(db, project, pin).catch((error: unknown) => {
    if (error instanceof AppError && error.statusCode === 409) return null;
    throw error;
  });
  const screen = await readScreen(db, pin, 'sme_task').catch((error: unknown) => {
    if (error instanceof AppError && error.statusCode === 409) return null;
    throw error;
  });
  // 20 Dec 2026: the new Setup (one library named, steps cited to the SOP) confirms Setup as well as the old entries.
  const brief = await confirmedBrief(db, project);
  const setupReady = Boolean((setup?.confirmed || brief) && !setup?.fit.length && pin.version === project.templateVersion);
  const screenReady = Boolean(screen?.current && !screen.fit.length);
  const reason = !setupReady
    ? 'Confirm Project Setup for the current template version before assigning a task.'
    : !screenReady
      ? 'Ask an Admin to check the published SME task screen before assigning a task.'
      : null;
  return { setupReady, screenReady, reason };
}

export async function requireV4Project(db: Db | Tx, project: ProjectPin) {
  const pin = await publishedScreenPin(db, project.templateId, project.clientId);
  if (!pin) throw conflict('Choose a project on a published Studio template.');
  return pin;
}

export async function v4Successors(db: Db | Tx, pin: StudioV4Release) {
  const rows = await db.studioV4Release.findMany({
    where: { clientId: pin.clientId, studioTenant: pin.studioTenant, templateKey: pin.templateKey,
      version: { gt: pin.version }, publication: { isNot: null }, template: { status: 'PUBLISHED' } },
    orderBy: { version: 'desc' },
    select: { templateId: true, version: true, fitStatuses: latestRetirement },
  });
  return rows.filter((row) => !row.fitStatuses[0]?.retired).map(({ templateId, version }) => ({ templateId, version }));
}

export async function lockSetup(tx: Tx, projectId: string) {
  await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${projectId}::uuid FOR UPDATE`;
}

export async function appendSetup(tx: Tx, projectId: string, pin: StudioV4Release, revision: number, declaration: string, entries: Record<string, Entry>, stamp: Stamp, confirmed: boolean) {
  return tx.v4ProjectSetupRevision.create({ data: {
    projectId, revision, templateId: pin.templateId, declarationSha256: declaration, entries: asJson(entries),
    actorId: stamp.by, actorName: stamp.name, confirmed,
  } });
}

const wordingSchema = new Ajv2020({ strict: false }).compile<C1ProjectWording>(JSON.parse(readFileSync(
  new URL('../../../../contracts/studio-shared/schemas/shared/project-wording.v1.schema.json', import.meta.url), 'utf8',
)));

export function assertWording(value: unknown, projectId: string, definition: C1ScreenDefinition): asserts value is C1ProjectWording {
  if (!wordingSchema(value) || value.project.id !== projectId) throw badRequest('Only wording for fields on this project may be changed.');
  try { fromC1Wording(value, definition); } catch (error) {
    if (error instanceof Refused) throw badRequest(error.reason);
    throw error;
  }
}

export async function wordingView(db: Db | Tx, projectId: string, definition: C1ScreenDefinition) {
  const row = await db.v4ProjectWordingRevision.findFirst({
    where: { projectId, screen: definition.screen }, orderBy: { revision: 'desc' },
  });
  const saved = row?.wording as unknown as C1ProjectWording | undefined;
  // Project wording follows fields across layout edits on the same procedure version.
  const fields = saved?.definition.template.key === definition.template.key
    && saved.definition.template.version === definition.template.version
    ? saved.fields.filter(({ field }) => definition.fields.some((placement) => placement.field === field))
    : [];
  const wording: C1ProjectWording = {
    schema_version: 'adi.utility.project-wording.v1', project: { id: projectId },
    definition: { template: definition.template, screen: definition.screen, version: definition.version }, fields,
  };
  return { revision: row?.revision ?? 0, wording };
}

export async function projectScreen(db: Db | Tx, pin: StudioV4Release, projectId: string, screen: Screen) {
  const view = await readScreen(db, pin, screen);
  const wording = view.current ? (await wordingView(db, projectId, view.current.definition)).wording : undefined;
  return { ...view, wording };
}
