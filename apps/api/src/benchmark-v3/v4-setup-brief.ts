/**
 * 20 Dec 2026: the new Project Setup, done by the PM or Admin as the senior SME (owner, 17 and 19 Dec; the agreed
 * Setup mockup). Six tabs: bank documents with their kind; the one rule library the project names; each
 * step's SOP citations, finding values and named bank values; routing and people; accepted documents per case kind;
 * review and confirm.
 *
 * Dynamic (principles 17, 18): what is asked comes from the published template. Its steps (name and what each must
 * establish, locked), its case kinds and their required documents, and its setup needs, which are now shown as labels
 * where they belong instead of being filled one by one. No template change (principle 3). Setup associates no rules:
 * the SME does that in each task (owner, 19 Dec). Nothing here names a template, bank or use case (principle 16).
 */
import { z } from 'zod';
import type { StudioV4Release } from '@prisma/client';
import type { Db, Tx } from '../db';
import { badRequest } from '../lib/errors';
import { plainWords } from '@praxis/shared';
import { librariesOf } from '../policy/library-import';
import { libraryList } from '../policy/rule-libraries';
import { isHandoff } from './v4-release-contract';

type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.filter(record) : []);
const text = (v: unknown) => (typeof v === 'string' ? v : '');

export const DOCUMENT_KINDS = [
  { value: 'sop', label: 'Procedure (SOP)' },
  { value: 'bank_policy', label: 'Bank policy' },
  { value: 'regulation', label: 'Regulation' },
  { value: 'state_rules', label: 'State rules' },
  { value: 'manual', label: 'Regulation manual' },
  { value: 'other', label: 'Other' },
] as const;
const KIND_VALUES = DOCUMENT_KINDS.map((k) => k.value) as [string, ...string[]];

const short = z.string().trim().max(300);
const long = z.string().trim().max(4000);
const section = z.object({ number: z.string().max(40).optional(), heading: z.string().max(300).optional(), text: z.string().max(500_000) }).strict();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const source = z.object({
  format: z.enum(['txt', 'md', 'docx', 'pdf']), mediaType: z.string().max(200), sizeBytes: z.number().int().positive(),
  sha256: hash, storageKey: z.string().max(400), textSha256: hash, textStorageKey: z.string().max(400), uploadedAt: z.string().datetime(),
}).strict();
const BriefDocument = z.object({
  id: z.string().regex(/^[a-z0-9-]{8,80}$/),
  name: z.string().trim().min(1).max(300),
  kind: z.enum(KIND_VALUES),
  note: short.default(''),
  sections: z.array(section).min(1).max(1000),
  source: source.optional(),
}).strict();
/** An SOP citation: the document (by its id on this Setup) and the section, by its own number or heading. */
const SopCitation = z.object({ document: z.string().max(80), section: z.string().trim().min(1).max(300) }).strict();
const NamedValue = z.object({ name: short.min(1), value: short.min(1), unit: short.default(''), source: short.default('') }).strict();
const StepBrief = z.object({
  sop: z.array(SopCitation).max(50).default([]),
  notInSop: z.boolean().default(false),
  meaning: long.default(''),
  findingValues: z.array(short.min(1)).max(20).default([]),
  values: z.array(NamedValue).max(50).default([]),
}).strict();
const Queue = z.object({ name: short.min(1), usedFor: short.default(''), acknowledgement: short.default(''), source: short.default('') }).strict();
const Role = z.object({ role: short.min(1), who: short.default(''), mayDecide: short.default(''), source: short.default('') }).strict();
const Accepted = z.object({ caseKind: short.min(1), document: short.min(1), accepted: short.default(''), source: short.default('') }).strict();
const zone = z.string().max(80).refine((name) => {
  if (!name) return true;
  try { new Intl.DateTimeFormat('en', { timeZone: name }); return true; } catch { return false; }
}, 'Not a time zone');

export const SetupBriefContent = z.object({
  documents: z.array(BriefDocument).max(30).default([]),
  /**
   * The one rule library the project names. 20 Dec 2026 (owner): a library record under Admin (`recordId`) and the
   * published revision the PM or Admin confirmed (`revision`). `projectId` is where the library's rows live (the
   * record's scope), so every reader of the library keeps working unchanged; Setups saved before carry only it.
   */
  library: z.object({
    projectId: z.string().uuid(), libraryId: z.string().max(200),
    recordId: z.string().uuid().optional(), revision: z.number().int().positive().optional(),
  }).strict().nullable().default(null),
  steps: z.record(z.string().max(300), StepBrief).default({}),
  routing: z.object({ queues: z.array(Queue).max(50).default([]), roles: z.array(Role).max(50).default([]), timeZone: zone.default('') }).strict().default({}),
  accepted: z.array(Accepted).max(200).default([]),
  /** 20 Dec 2026: set when a confirmed Setup is re-opened for correction: why, by whom, and the send-backs it answers. */
  correction: z.object({
    reason: z.string().trim().min(1).max(4000), by: short, at: z.string().max(40),
    sendBacks: z.array(z.string().max(200)).max(50).default([]), fromRevision: z.number().int().positive(),
  }).strict().optional(),
}).strict();
export type SetupBriefContent = z.infer<typeof SetupBriefContent>;

/** What the template asks of Setup, read from the published template. The goals are locked. */
export interface BriefShape {
  template: { key: string; version: number };
  /** goal: the template's goal in words; goalKey: as the template writes it. */
  steps: { name: string; goal: string; goalKey: string; labels: string[] }[];
  caseKinds: { name: string; label: string; documents: string[]; labels: string[] }[];
  documentLabels: string[];
  routingLabels: string[];
  needsQueues: boolean;
  needsRoles: boolean;
  decisions: string[];
  reviews: string[];
}

const readable = (id: string) => id.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** A setup need as a label: what the template names, in words (the bank supplies its own on this screen). */
function needLabel(n: Row): string {
  const kind = text(n.kind);
  if (kind === 'rule') return `Rule kind: ${readable(text(n.rule_ref) || text(n.id))}`;
  if (kind === 'value') return `Value: ${readable(text(n.id))}${n.value_kind ? ` (${text(n.value_kind).replace(/_/g, ' ')})` : ''}`;
  if (kind === 'document') return `Document: ${text(n.document_kind) || readable(text(n.id))}`;
  if (kind === 'queue') return `Queue: ${readable(text(n.id))}`;
  if (kind === 'role') return `Role: ${readable(text(n.id))}`;
  if (kind === 'accepted_document') return `Accepted document: ${text(n.required_document) || readable(text(n.id))}`;
  return readable(text(n.id));
}

export function briefShape(pin: Pick<StudioV4Release, 'handoff' | 'templateKey' | 'version'>): BriefShape {
  const template = isHandoff(pin.handoff) ? (pin.handoff.compiled.template as unknown as Row) : {};
  const needs = rows(template.setup_needs);
  const traces = (n: Row, kind: string, name: string) => rows(n.traces_to).some((t) => t.kind === kind && t.name === name)
    || (kind === 'step' && Array.isArray(n.covers_steps) && n.covers_steps.includes(name));
  const steps = rows(template.steps).map((s) => {
    const name = text(s.name);
    return { name, goal: plainWords(text(s.establishes)), goalKey: text(s.establishes), labels: needs.filter((n) => n.kind !== 'document' && traces(n, 'step', name)).map(needLabel) };
  });
  const caseKinds = rows(template.case_kinds).map((k) => {
    const documents = Array.isArray(k.required_documents) ? k.required_documents.map(text).filter(Boolean) : [];
    return {
      name: text(k.name), label: plainWords(text(k.name)), documents,
      labels: needs.filter((n) => n.kind === 'accepted_document' && documents.includes(text(n.required_document))).map(needLabel),
    };
  });
  const placed = (n: Row) => steps.some((s) => traces(n, 'step', s.name));
  return {
    template: { key: pin.templateKey, version: pin.version },
    steps,
    caseKinds,
    documentLabels: needs.filter((n) => n.kind === 'document').map(needLabel),
    routingLabels: needs.filter((n) => n.kind === 'queue' || n.kind === 'role' || (n.kind === 'value' && !placed(n))).map(needLabel),
    needsQueues: needs.some((n) => n.kind === 'queue'),
    needsRoles: needs.some((n) => n.kind === 'role') || rows(template.reviews).length > 0,
    decisions: rows(template.decisions).map((d) => text(d.name)).filter(Boolean),
    reviews: rows(template.reviews).map((r) => text(r.name)).filter(Boolean),
  };
}

/** The section's name as the document gives it: its number and heading, or its first words when it has neither. */
export const sectionLabel = (s: { number?: string; heading?: string; text: string }) =>
  [s.number, s.heading].filter(Boolean).join(' ') || s.text.trim().slice(0, 60);

/** Checks the saved content against the template: only its steps and case kinds, and citations to real SOP sections. */
export function briefProblems(shape: BriefShape, content: SetupBriefContent): string[] {
  const out: string[] = [];
  const stepNames = new Set(shape.steps.map((s) => s.name));
  for (const name of Object.keys(content.steps)) if (!stepNames.has(name)) out.push(`The template has no step "${name}".`);
  const sops = new Map(content.documents.filter((d) => d.kind === 'sop').map((d) => [d.id, d]));
  for (const [name, step] of Object.entries(content.steps)) {
    for (const c of step.sop) {
      const doc = sops.get(c.document);
      if (!doc) out.push(`${name}: cite a section of an uploaded SOP.`);
      else if (!doc.sections.some((s) => sectionLabel(s) === c.section)) out.push(`${name}: "${c.section}" is not a section of ${doc.name}.`);
    }
    if (step.notInSop && step.sop.length) out.push(`${name}: either cite the SOP or mark the step as not covered by it, not both.`);
  }
  const ids = new Set<string>();
  for (const d of content.documents) { if (ids.has(d.id)) out.push(`${d.name}: appears twice.`); ids.add(d.id); }
  const pairs = new Set(shape.caseKinds.flatMap((k) => k.documents.map((d) => `${k.name}\u0000${d}`)));
  for (const a of content.accepted) if (!pairs.has(`${a.caseKind}\u0000${a.document}`)) out.push(`The template has no required document "${a.document}" for "${a.caseKind}".`);
  return out;
}

export interface Check { ok: boolean; text: string; tab: string }

/**
 * 20 Dec 2026: what Setup may name. A library record of this client, its scope as stored, and (when given) one of its
 * published revisions; or the library a project still holds, only when the Setup already named it before.
 */
export async function libraryNameProblems(db: Db | Tx, clientId: string, library: SetupBriefContent['library'], before: SetupBriefContent['library'] | null): Promise<string[]> {
  if (!library) return [];
  if (library.recordId) {
    const rec = await db.ruleLibrary.findFirst({ where: { id: library.recordId, clientId } });
    if (!rec) return ['That rule library is not one of this client\'s libraries.'];
    if (rec.scopeId !== library.projectId) return [`The rule library "${rec.name}" was named with the wrong place for its rules. Choose it again.`];
    if (library.revision && !(await db.policyLibraryExport.findFirst({ where: { clientId, projectId: rec.scopeId, revision: library.revision }, select: { id: true } }))) {
      return [`Revision ${library.revision} of "${rec.name}" is not published.`];
    }
    return [];
  }
  if (before?.projectId === library.projectId) return [];
  if (await db.ruleLibrary.findFirst({ where: { clientId, scopeId: library.projectId }, select: { id: true } })) return ['Choose the library again from the list: it is now a rule library under Admin.'];
  return ['Name a rule library from Admin → Rule libraries.'];
}


export interface SetupLibrary {
  recordId: string | null; name: string; description: string; projectId: string; libraryId: string;
  rules: number; approved: number; draft: number; excluded: number; revision: number | null; revisions: number[];
  /** Set for a library still held by a project (named before libraries had their own records). */
  heldBy: string | null;
}

/**
 * The libraries Setup can name: the client's library records under Admin. A Setup saved before, naming a library a
 * project still holds, keeps it as its one extra entry (marked held), so nothing it named disappears.
 */
export async function setupLibraries(db: Db | Tx, clientId: string, named: SetupBriefContent['library']): Promise<SetupLibrary[]> {
  const records: SetupLibrary[] = (await libraryList(db, clientId)).map((r) => ({
    recordId: r.id, name: r.name, description: r.description, projectId: r.scopeId, libraryId: r.lastImport?.fileLibraryId ?? r.name,
    ...r.counts, revision: r.published?.revision ?? null, revisions: r.revisions, heldBy: null,
  }));
  if (named && !records.some((r) => r.projectId === named.projectId)) {
    const held = (await librariesOf(db, clientId)).find((l) => l.projectId === named.projectId);
    if (held) {
      const revisions = (await db.policyLibraryExport.findMany({ where: { clientId, projectId: held.projectId }, select: { revision: true }, orderBy: { revision: 'desc' } })).map((e) => e.revision);
      records.push({ recordId: null, name: held.libraryId, description: '', projectId: held.projectId, libraryId: held.libraryId, rules: held.rules, approved: held.approved, draft: held.draft, excluded: held.excluded, revision: held.revision, revisions, heldBy: held.projectName });
    }
  }
  return records;
}


/** What must hold before Setup is confirmed: every line shown on Review and confirm, passed or not. */
export async function briefChecks(db: Db | Tx, clientId: string, shape: BriefShape, content: SetupBriefContent): Promise<Check[]> {
  const checks: Check[] = [];
  checks.push({ ok: content.documents.some((d) => d.kind === 'sop'), text: 'A procedure (SOP) is uploaded', tab: 'documents' });
  const library = content.library ? (await setupLibraries(db, clientId, content.library)).find((l) => l.projectId === content.library!.projectId) : null;
  checks.push({ ok: Boolean(library), text: 'A rule library is named', tab: 'library' });
  if (library && library.recordId) {
    // 20 Dec 2026 (owner): a library under Admin is shared, so Setup confirms one published revision of it; only
    // approved rules are ever in a revision, and later drafts or revisions change nothing here until Setup names them.
    const named = content.library?.revision ?? null;
    const ok = named !== null && library.revisions.includes(named);
    checks.push({ ok, text: ok ? `Revision ${named} of the library "${library.name}" is named, and it is published` : library.revision === null ? 'The library is published by the Admin, and its revision named here' : 'A published revision of the library is named', tab: 'library' });
  } else if (library) {
    checks.push({ ok: library.draft === 0 && library.approved > 0, text: `Every rule in the library is approved (${library.approved} approved, ${library.draft} draft)`, tab: 'library' });
    checks.push({ ok: library.revision !== null, text: library.revision !== null ? `The library is published (revision ${library.revision})` : 'The library is published by the Admin', tab: 'library' });
  }
  for (const s of shape.steps) {
    const b = content.steps[s.name];
    // Owner, 17 and 19 Dec: the senior SME gives each step's meaning at the bank; it is the step's goal for the SME.
    const ok = Boolean(b && b.meaning.trim() && b.findingValues.some((v) => v.trim()) && (b.sop.length > 0 || b.notInSop));
    checks.push({ ok, text: `${s.name}: meaning, finding values, and SOP cited or marked not covered`, tab: 'steps' });
  }
  if (shape.needsQueues) checks.push({ ok: content.routing.queues.length > 0, text: 'Queues named', tab: 'routing' });
  if (shape.needsRoles) checks.push({ ok: content.routing.roles.length > 0, text: 'Roles named', tab: 'routing' });
  checks.push({ ok: Boolean(content.routing.timeZone), text: 'Time zone set', tab: 'routing' });
  const missing = shape.caseKinds.flatMap((k) => k.documents.filter((d) => !content.accepted.some((a) => a.caseKind === k.name && a.document === d && a.accepted.trim())).map((d) => `${k.name}: ${d}`));
  if (shape.caseKinds.some((k) => k.documents.length)) checks.push({ ok: missing.length === 0, text: missing.length ? `Accepted documents set for every case kind (${missing.length} left: ${missing.slice(0, 4).join('; ')})` : 'Accepted documents set for every case kind', tab: 'accepted' });
  for (const p of briefProblems(shape, content)) checks.push({ ok: false, text: p, tab: 'steps' });
  return checks;
}

export function parseBrief(value: unknown): SetupBriefContent {
  const parsed = SetupBriefContent.safeParse(value ?? {});
  if (!parsed.success) throw badRequest(`Check the Setup values: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}.`);
  return parsed.data;
}

export async function latestBrief(db: Db | Tx, projectId: string) {
  return db.v4ProjectSetupBrief.findFirst({ where: { projectId }, orderBy: { revision: 'desc' } });
}

/**
 * The confirmed brief for the project's current template, or null: the latest confirmed revision. While a confirmed
 * Setup is re-opened for correction, the last confirmed one still counts (tasks keep working); the corrected one counts
 * once it is confirmed again.
 */
export async function confirmedBrief(db: Db | Tx, project: { id: string; templateId: string }) {
  const row = await db.v4ProjectSetupBrief.findFirst({ where: { projectId: project.id, templateId: project.templateId, confirmed: true }, orderBy: { revision: 'desc' } });
  if (!row) return null;
  return { revision: row.revision, by: row.actorName, at: row.createdAt.toISOString(), content: SetupBriefContent.parse(row.content) };
}

/** Whether the project's Setup is re-opened for correction: confirmed before, and the latest revision is not. */
export async function reopenedBrief(db: Db | Tx, project: { id: string; templateId: string }) {
  const latest = await latestBrief(db, project.id);
  if (!latest || latest.confirmed || latest.templateId !== project.templateId) return null;
  const content = SetupBriefContent.parse(latest.content);
  return content.correction ? { revision: latest.revision, correction: content.correction } : null;
}

export async function briefAt(db: Db | Tx, projectId: string, revision: number) {
  const row = await db.v4ProjectSetupBrief.findUnique({ where: { projectId_revision: { projectId, revision } } });
  return row ? SetupBriefContent.parse(row.content) : null;
}

export type StepPart = 'meaning' | 'finding_values' | 'values' | 'sop' | 'library';
/** Which parts of each step changed between two Setup revisions (the SME sees these flagged on their task). */
export function stepChanges(before: SetupBriefContent | null, after: SetupBriefContent | null): Record<string, StepPart[]> {
  const out: Record<string, StepPart[]> = {};
  if (!before || !after) return out;
  const names = new Set([...Object.keys(before.steps), ...Object.keys(after.steps)]);
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  for (const name of names) {
    const a = before.steps[name];
    const b = after.steps[name];
    const parts: StepPart[] = [];
    if (!same(a?.meaning?.trim(), b?.meaning?.trim())) parts.push('meaning');
    if (!same(a?.findingValues, b?.findingValues)) parts.push('finding_values');
    if (!same(a?.values, b?.values)) parts.push('values');
    if (!same(a?.sop, b?.sop) || !same(a?.notInSop, b?.notInSop)) parts.push('sop');
    // 20 Dec 2026 (review of PR #163): a different library changes what every step's rules mean.
    if (!same(before.library?.projectId, after.library?.projectId)) parts.push('library');
    if (parts.length) out[name] = parts;
  }
  return out;
}
