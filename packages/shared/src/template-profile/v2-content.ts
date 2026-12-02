import { z } from 'zod';
import { ISO_JURISDICTION, REGULATION_ID } from '../policy';
import { sectionFieldProblems } from './helpers';
import type { TemplateProfileField } from './schema';

/**
 * E-021 / E-022 content bodies Authoring owns (contracts-e022 §5–§9, Authoring's review of draft 1). Snake case: these
 * bodies travel between the apps as content and are hashed with JCS.
 */

const text = (max = 300) => z.string().trim().min(1).max(max);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');

/** An IANA time zone the runtime knows (for example Asia/Kolkata). */
export const isTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** A time span the engine can count: business units skip the profile's weekend days and holidays. */
export const WorkDuration = z.object({ amount: z.number().positive().max(100_000), unit: z.enum(['minutes', 'hours', 'business_hours', 'business_days']) }).strict();
export type WorkDuration = z.infer<typeof WorkDuration>;
export const WORK_DURATION_UNITS: Record<WorkDuration['unit'], [string, string]> = { minutes: ['minute', 'minutes'], hours: ['hour', 'hours'], business_hours: ['business hour', 'business hours'], business_days: ['business day', 'business days'] };
export const durationWords = (d: WorkDuration) => `${d.amount} ${WORK_DURATION_UNITS[d.unit][d.amount === 1 ? 0 : 1]}`;

const QueueId = z.string().regex(/^[A-Z][A-Z0-9-]{0,39}$/, 'capitals, digits and hyphens (IN-DUTY-OFFICER)');

/** contracts-e022 §6 `profile` v1: a bank entity's operating settings (E-021 Profile kind). */
export const BankProfileBody = z
  .object({
    name: text(200),
    /** The bank entity's code (contracts-e022 §6, P1): equal to the entity_id of every case a task uses. */
    entity: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,31}$/, 'capitals, digits, hyphens and underscores (NB-IN)'),
    jurisdiction: z.string().regex(/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/, 'ISO code, for example IN or US-NY'),
    currency: z.string().regex(/^[A-Z]{3}$/, 'ISO currency code, for example INR'),
    time_zone: z.string().refine(isTimeZone, 'an IANA time zone, for example Asia/Kolkata'),
    calendar: z
      .object({
        name: text(200),
        /** 0 = Sunday … 6 = Saturday. */
        weekend_days: z.array(z.number().int().min(0).max(6)).max(7),
        /** Profile local time. Required when any duration counts business hours (Studio, contracts-e022 §6 draft 2). */
        working_hours: z.object({ start: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'HH:MM'), end: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'HH:MM') }).strict().optional(),
        holidays: z.array(z.object({ date: isoDate, name: text(200) }).strict()).max(400),
      })
      .strict(),
    queues: z.array(z.object({ queue_id: QueueId, purpose: text(200), backup_queue_id: QueueId.optional(), ack_target: WorkDuration }).strict()).max(50),
    internal_due_times: z.array(z.object({ item: text(200), due: WorkDuration }).strict()).max(50),
    delegated_authority: z.array(z.object({ role: text(100), may: z.array(text(200)).max(50), may_not: z.array(text(200)).max(50).default([]) }).strict()).max(50),
    source_hierarchy: z.array(text(200)).max(20),
  })
  .strict();
export type BankProfileBody = z.infer<typeof BankProfileBody>;

/** Problems beyond the shape: unique queue ids, a backup that names a real queue, unique holiday dates. */
export function bankProfileProblems(b: BankProfileBody): string[] {
  const out: string[] = [];
  const ids = new Set<string>();
  for (const q of b.queues) {
    if (ids.has(q.queue_id)) out.push(`Queue ${q.queue_id} appears twice`);
    ids.add(q.queue_id);
  }
  for (const q of b.queues) {
    if (q.backup_queue_id === q.queue_id) out.push(`Queue ${q.queue_id} can’t be its own backup`);
    else if (q.backup_queue_id && !ids.has(q.backup_queue_id)) out.push(`Queue ${q.queue_id}: its backup ${q.backup_queue_id} is not one of the profile’s queues`);
  }
  const days = new Set<string>();
  for (const h of b.calendar.holidays) {
    if (days.has(h.date)) out.push(`Holiday ${h.date} appears twice`);
    days.add(h.date);
  }
  const wh = b.calendar.working_hours;
  if (wh && wh.start >= wh.end) out.push(`Working hours: the start ${wh.start} must be before the end ${wh.end}`);
  const usesBusinessHours = [...b.queues.map((q) => q.ack_target), ...b.internal_due_times.map((d) => d.due)].some((d) => d.unit === 'business_hours');
  if (usesBusinessHours && !wh) out.push('Working hours: required, because a target or due time counts business hours');
  if (b.calendar.weekend_days.length === 7) out.push('Weekend days: at least one day must be a working day');
  return out;
}

/**
 * The parts of a profile (its top-level keys). contracts-e022 §6: a profile is always this operating profile (what the
 * engine reads: calendar, queues, authority); a template's profile section may declare fields named after these parts,
 * and their visibility says which parts the agent sees. Other per-project settings are a project-level section with
 * declared fields, not a different profile shape (D-145).
 */
export const PROFILE_PARTS: readonly string[] = Object.keys(BankProfileBody.shape);

/** The project-level "inputs" kind (Environment and data): the Studio-released versions this project binds. */
export const InputsBinding = z
  .object({
    environment: z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,99}$/), version: z.string().regex(/^[0-9]{1,6}$/) }).strict(),
    /** The alias is Studio's dataset name (contracts-e022 §4: the shared content id rule). */
    dataset: z.object({ alias: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/, 'the dataset’s name in Studio (letters, numbers, - _ .)'), version: z.number().int().positive() }).strict(),
  })
  .strict();
export type InputsBinding = z.infer<typeof InputsBinding>;

/** The project-level "rubric" kind: the defaults every new task's rubric starts from, inside the declared scale. */
export const RubricDefaults = z
  .object({
    passMark: z.number().min(0).max(1000),
    /** Added to the template's own critical failures. */
    criticalFailures: z.array(text(300)).max(50).default([]),
  })
  .strict();
export type RubricDefaults = z.infer<typeof RubricDefaults>;

/**
 * D-172 (A2 §1): a project-level table: the PM's rows under the section's fields as columns (UC1's escalation matrix).
 * The first column is each row's key.
 */
export const TableContent = z.object({ rows: z.array(z.record(z.string(), z.unknown())).max(2000) }).strict();
export type TableContent = z.infer<typeof TableContent>;

/**
 * Why a table's rows can't be saved (empty = they can): at least one row; each row's cells checked against their columns
 * (type, required, options), no cell outside the columns; the first column filled and unique (ignoring case). Pure.
 */
export function tableProblems(section: { key: string; title: string; fields: TemplateProfileField[] }, content: unknown): string[] {
  const r = TableContent.safeParse(content);
  if (!r.success) return r.error.issues.map((i) => `${i.path.join('.') || 'rows'}: ${i.message}`);
  const cols = section.fields;
  const known = new Set(cols.map((c) => c.key));
  const key = cols[0];
  const out: string[] = [];
  if (!r.data.rows.length) out.push(`${section.title}: add at least one row`);
  const seen = new Map<string, number>();
  r.data.rows.forEach((row, i) => {
    const n = `Row ${i + 1}`;
    for (const k of Object.keys(row)) if (!known.has(k)) out.push(`${n}: ${k} is not a column of ${section.title}`);
    for (const p of sectionFieldProblems(section.key, cols, row)) out.push(`${n}: ${p.message}`);
    if (!key) return;
    const raw = row[key.key];
    const v = raw === undefined || raw === null ? '' : String(raw).trim();
    if (!v) {
      if (key.required !== true) out.push(`${n}: ${key.label} is the row’s key, so it is required`);
      return;
    }
    const k = v.toLowerCase();
    if (seen.has(k)) out.push(`${n}: ${key.label} “${v}” is also row ${seen.get(k)! + 1}’s; each row’s ${key.label} is different`);
    else seen.set(k, i);
  });
  return out;
}

/**
 * D-173 (A2 §2): the project's regulations library (kind `regulations`), the PM's content. Each regulation: its key, its
 * citation and title, jurisdiction, version, when it takes effect (a date or a note), issuer, status and source, and its
 * text held as a policy document of kind "regulation" (uploaded or pasted) or "by reference".
 */
export const RegulationText = z.object({ documentId: z.string().uuid(), documentVersion: z.number().int().positive(), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export const RegulationEntry = z
  .object({
    regulationId: z.string().regex(REGULATION_ID, 'letters, numbers and - _ . : (up to 80)'),
    title: text(300),
    jurisdiction: z.string().regex(ISO_JURISDICTION, 'an ISO code such as US, IN or US-CA'),
    version: text(40),
    effective: text(200),
    issuer: text(200),
    status: text(40),
    source: text(500),
    text: RegulationText.optional(),
    byReference: z.boolean().optional(),
  })
  .strict();
export type RegulationEntry = z.infer<typeof RegulationEntry>;
export const RegulationsContent = z.object({ regulations: z.array(RegulationEntry).max(500) }).strict();
export type RegulationsContent = z.infer<typeof RegulationsContent>;

/** Why a regulations library can't be saved (empty = it can): at least one; ids different; each holds its text or is by reference. Pure. */
export function regulationsProblems(content: unknown): string[] {
  const r = RegulationsContent.safeParse(content);
  if (!r.success) return r.error.issues.map((i) => `${i.path.join('.') || 'regulations'}: ${i.message}`);
  const out: string[] = [];
  if (!r.data.regulations.length) out.push('Regulations: add at least one regulation');
  const seen = new Set<string>();
  r.data.regulations.forEach((g, i) => {
    const n = `Regulation ${i + 1} (${g.regulationId})`;
    if (seen.has(g.regulationId.toLowerCase())) out.push(`${n}: the id is used twice`);
    seen.add(g.regulationId.toLowerCase());
    if (g.text && g.byReference) out.push(`${n}: either hold its text or mark it by reference, not both`);
    else if (!g.text && !g.byReference) out.push(`${n}: upload or paste its text, or mark it by reference`);
  });
  return out;
}

/** Any other project-level kind: the values of the section's declared fields. */
export const FieldValues = z.object({ values: z.record(z.string(), z.unknown()) }).strict();
export type FieldValues = z.infer<typeof FieldValues>;

/** SOP ids (TRIAGE-01, ESC-03-URGENT): capitals, digits and hyphens. */
export const SOP_ID = /^[A-Z][A-Z0-9-]{0,39}$/;
