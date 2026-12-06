import { PROJECT_POLICY_ID_PATTERN } from './anvil-project-policy';
import { ClauseCondition } from './clause-condition';
import { isIsoJurisdiction } from './iso-jurisdiction';
import { ISO_JURISDICTION, LIBRARY_ISSUERS, LIBRARY_PROCESSES, LIBRARY_SUBJECTS, LibraryScope, REGULATION_ID, type LIBRARY_RULE_KINDS, type RuleLibraryMeta } from './policy';
import { BankProfileBody, bankProfileProblems, SOP_ID, type WorkDuration } from './template-profile/v2-content';

/**
 * E-030 (the owner's "both, start with B", 2 Dec 2026): "Import from design" on a project's Setup tab. The design agent
 * writes a bank's setup values the way its preview shows them, as label keys and row arrays. They come in a file of their
 * own (uc1-us-setup-values.json: `design_run` and `values`) or in a bundle (bundle.json: `setup_values.<BANK>`). This
 * reads them into what the setup sections hold.
 *
 * Nothing is guessed. A value the file doesn't give is left out, and a note says so in plain words. That covers holiday
 * dates when only a count is given, a due time without a duration, and an environment version that isn't released.
 * A given id is kept exactly as given (the owner's "Yes, change Authoring", D-180). Pure: the API plans and applies the
 * import, and the PM still confirms each section, ticks rules and publishes.
 */

export type DesignPart = 'profile' | 'regulations' | 'rules' | 'sops' | 'tables' | 'data';
export const DESIGN_PARTS: readonly DesignPart[] = ['profile', 'regulations', 'rules', 'sops', 'tables', 'data'];

export interface DesignRegulation {
  regulationId: string;
  /** False when the file gave no id and one was made from the jurisdiction and issuer (the PM can change it). */
  idGiven: boolean;
  title: string;
  jurisdiction: string;
  version: string;
  effective: string;
  issuer: string;
  status: string;
  source: string;
}
export interface DesignRule {
  /** The row's own id, exactly as given (PIL-TRG-US-01), never shortened. */
  ruleKey: string;
  text: string;
  applies: string;
  source: string;
  status: string;
  /** The requirement type (must, must not, may, definition) when the design says it; null leaves it for the PM. */
  kind: 'obligation' | 'prohibition' | 'permission' | 'definition' | null;
  /** D-215: the policy library parts (C1) the design gives; a part it doesn't give is left out. */
  library: DesignRuleLibrary;
  /** D-215: null = the design gives no condition; { value: null } = always within its process; else the predicate. */
  condition: { value: ClauseCondition } | null;
  /** D-215: the date the rule is in force from (YYYY-MM-DD), when the design gives it. */
  inForceFrom: string | null;
}
export type LibraryRuleKind = (typeof LIBRARY_RULE_KINDS)[number];
/** D-215: the library parts a design rule may give (C1 policy-library.v1 names, camelCase as on the rule). */
export type DesignRuleLibrary = Pick<RuleLibraryMeta, 'kind' | 'issuer' | 'jurisdiction' | 'subject' | 'scope' | 'implementsRegulation'>;
export interface DesignSop {
  sopId: string;
  title: string;
  kind: string;
  version: string;
  steps: number | null;
}
export interface DesignTable {
  /** The design's tab key (escalation) and title; the API finds the template's table section from them. */
  tabKey: string;
  title: string;
  /** The design's columns, when the file names them; rows are positional under them. */
  columns: { key: string; label: string }[];
  rows: string[][];
}
export interface DesignData {
  environmentId: string | null;
  environmentVersion: string | null;
  datasetAlias: string | null;
  datasetVersion: number | null;
  /** The file's own words for each value, shown in the review. */
  text: { environment: string; environmentVersion: string; datasetAlias: string; datasetVersion: string };
}
export interface DesignSetup {
  designRun: string;
  /** The bundle's bank key when the file is a bundle (setup_values.<BANK>); null for a single bank's file. */
  bank: string | null;
  family: { id: string; version: number } | null;
  profile: { profileKey: string; body: Record<string, unknown> } | null;
  regulations: DesignRegulation[];
  rules: DesignRule[];
  sops: DesignSop[];
  tables: DesignTable[];
  data: DesignData | null;
  /** What the file gives that can't be filled, per part, in plain words. */
  notes: Record<DesignPart, string[]>;
  /** Values that are wrong (an id with spaces, a profile that fails its checks), per part. */
  problems: Record<DesignPart, string[]>;
}

export type DesignReadResult = { ok: true; setup: DesignSetup; banks: string[] } | { ok: false; problem: string; banks: string[] };

const DESIGN_RUN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
const PROFILE_KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ENVIRONMENT_ID = /^[a-z0-9][a-z0-9_.-]{0,99}$/;
const DATASET_ALIAS = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const BLANK = new Set(['', '—', '–', '-', 'n/a', 'na', 'none', 'null']);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '').trim();
/** A cell's text, with the preview's "—" (and other empty markers) read as empty. */
const cell = (v: unknown) => (BLANK.has(str(v).toLowerCase()) ? '' : str(v));
const normKey = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '');
/** A value by any of its names, ignoring case, spaces, hyphens and underscores ("Time zone" = time_zone). */
function pick(o: unknown, ...names: string[]): unknown {
  if (!isObj(o)) return undefined;
  const want = new Set(names.map(normKey));
  for (const [k, v] of Object.entries(o)) if (want.has(normKey(k))) return v;
  return undefined;
}
const rowsOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** A row's cells: positional for an array row, by name (any of each column's names) for an object row. */
function cellsOf(row: unknown, columns: string[][]): string[] {
  if (Array.isArray(row)) return columns.map((_, i) => str(row[i]));
  if (isObj(row)) return columns.map((names) => str(pick(row, ...names)));
  return columns.map(() => '');
}
const upperSlug = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '');

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** "saturday, sunday" → [0, 6] (0 = Sunday), and the words that are not days. Pure. */
export function parseWeekendDays(text: string): { days: number[]; unknown: string[] } {
  const days = new Set<number>();
  const unknown: string[] = [];
  for (const raw of text.split(/,|;|\/|\band\b/i)) {
    const w = raw.trim().toLowerCase();
    if (!w) continue;
    const i = DAYS.findIndex((d) => d === w || (w.length >= 3 && d.startsWith(w)));
    if (i >= 0) days.add(i);
    else unknown.push(raw.trim());
  }
  return { days: [...days].sort((a, b) => a - b), unknown };
}

/** "09:00–17:00" (or 9:00-17:00, 09:00 to 17:00) → { start, end } in HH:MM, or null. Pure. */
export function parseWorkingHours(text: string): { start: string; end: string } | null {
  const m = /^(\d{1,2}):(\d{2})\s*(?:–|—|-|to)\s*(\d{1,2}):(\d{2})$/i.exec(text.trim());
  if (!m) return null;
  const hhmm = (h: string, mm: string) => `${h.padStart(2, '0')}:${mm}`;
  const start = hhmm(m[1]!, m[2]!);
  const end = hhmm(m[3]!, m[4]!);
  const ok = (t: string) => /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(t);
  return ok(start) && ok(end) ? { start, end } : null;
}

/**
 * "24 hours", "2 business days", "30 minutes", "1 day" → a duration the profile can hold, or null. Calendar days are
 * counted as 24 hours each (the profile has no calendar-day unit). Pure.
 */
export function parseWorkDuration(text: string): WorkDuration | null {
  const m = /^(\d+(?:\.\d+)?)\s*(business\s+hours?|business\s+days?|working\s+days?|hours?|hrs?|h|minutes?|mins?|days?)$/i.exec(text.trim());
  if (!m) return null;
  const amount = Number(m[1]);
  const u = m[2]!.toLowerCase().replace(/\s+/g, ' ');
  const out: WorkDuration | null = u.startsWith('business hour')
    ? { amount, unit: 'business_hours' }
    : u.startsWith('business day') || u.startsWith('working day')
      ? { amount, unit: 'business_days' }
      : /^(hours?|hrs?|h)$/.test(u)
        ? { amount, unit: 'hours' }
        : /^(minutes?|mins?)$/.test(u)
          ? { amount, unit: 'minutes' }
          : { amount: amount * 24, unit: 'hours' };
  return out.amount > 0 && out.amount <= 100_000 ? out : null;
}

/** A list in one cell: split on semicolons when there are any, otherwise on commas; "—" is an empty list. */
const listOf = (text: string) =>
  cell(text)
    ? cell(text)
        .split(text.includes(';') ? ';' : ',')
        .map((x) => x.trim())
        .filter((x) => !BLANK.has(x.toLowerCase()))
    : [];

/** A version number as the design writes it: "3", "v3" or "version 3"; anything else is not a version number. */
const versionNumber = (text: string) => /^(?:v(?:ersion)?\s*)?(\d{1,6})$/i.exec(text.trim())?.[1] ?? null;
/** The first word of a value that fits an id pattern ("uc1-us-env (to build in Studio)" → uc1-us-env). */
const firstId = (text: string, re: RegExp) => {
  const w = text.trim().split(/\s+/)[0] ?? '';
  return re.test(w) ? w : null;
};

function readHolidays(v: unknown, notes: string[]): { date: string; name: string }[] {
  const out: { date: string; name: string }[] = [];
  const add = (date: string, name: string) => out.push({ date, name: name || 'Holiday' });
  if (Array.isArray(v)) {
    for (const h of v) {
      if (isObj(h)) {
        const date = str(pick(h, 'date'));
        if (/^\d{4}-\d{2}-\d{2}$/.test(date)) add(date, str(pick(h, 'name', 'holiday')));
      } else {
        const m = /^(\d{4}-\d{2}-\d{2})\s*[:·-]?\s*(.*)$/.exec(str(h));
        if (m) add(m[1]!, m[2]!.trim());
      }
    }
    return out;
  }
  const t = str(v);
  if (!t) return out;
  for (const part of t.split(/;|\n/)) {
    const m = /(\d{4}-\d{2}-\d{2})\s*[:·-]?\s*(.*)$/.exec(part.trim());
    if (m) add(m[1]!, m[2]!.trim());
  }
  if (!out.length) notes.push(`Holidays: the design says “${t}” but lists no dates; add them on the bank profile.`);
  return out;
}

function readProfile(bankV: unknown, notes: string[], problems: string[]): DesignSetup['profile'] {
  if (!isObj(bankV)) return null;
  const id = isObj(pick(bankV, 'identity')) ? (pick(bankV, 'identity') as Record<string, unknown>) : bankV;
  const name = cell(pick(id, 'name'));
  const entity = cell(pick(id, 'entity'));
  const given = cell(pick(id, 'profile key', 'profileKey'));
  const derived = entity.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const profileKey = PROFILE_KEY.test(given) && given.length <= 60 ? given : derived.slice(0, 60);
  if (given && profileKey !== given) notes.push(`Profile key: “${given}” is not a profile key (small letters, digits and hyphens); “${profileKey}” is used.`);

  const cal = pick(bankV, 'calendar');
  const weekend = parseWeekendDays(cell(pick(cal, 'weekend days')));
  if (weekend.unknown.length) notes.push(`Weekend days: “${weekend.unknown.join(', ')}” are not days of the week; left out.`);
  const hoursText = cell(pick(cal, 'working hours'));
  const workingHours = hoursText ? parseWorkingHours(hoursText) : null;
  if (hoursText && !workingHours) notes.push(`Working hours: “${hoursText}” is not a start and end time (09:00–17:00); left out.`);
  const holidays = readHolidays(pick(cal, 'holidays'), notes);

  const queueRows = rowsOf(pick(bankV, 'queues')).map((r) => cellsOf(r, [['queue_id', 'queue', 'id'], ['purpose', 'name'], ['backup_queue_id', 'backup'], ['ack_target', 'acknowledgement target', 'ack']]));
  const queues: Record<string, unknown>[] = [];
  for (const [qid, purpose, backup, ack] of queueRows) {
    const target = parseWorkDuration(cell(ack));
    if (!target) {
      notes.push(`Queue ${qid || '(no id)'}: “${str(ack)}” is not an acknowledgement target (for example 24 hours); the queue is left out.`);
      continue;
    }
    queues.push({ queue_id: qid, purpose: cell(purpose), ...(cell(backup) ? { backup_queue_id: cell(backup) } : {}), ack_target: target });
  }
  const kept = new Set(queues.map((q) => q.queue_id));
  for (const q of queues) {
    if (q.backup_queue_id && !kept.has(q.backup_queue_id as string) && queueRows.some(([qid]) => qid === q.backup_queue_id)) {
      notes.push(`Queue ${q.queue_id as string}: its backup ${q.backup_queue_id as string} was left out, so it has no backup.`);
      delete q.backup_queue_id;
    }
  }

  const dueTimes: Record<string, unknown>[] = [];
  for (const [item, due] of rowsOf(pick(bankV, 'due', 'internal due times')).map((r) => cellsOf(r, [['item', 'name'], ['due', 'duration']]))) {
    const d = parseWorkDuration(cell(due));
    if (d) dueTimes.push({ item: cell(item), due: d });
    else notes.push(`Internal due time “${item}”: the design gives no duration (“${str(due)}”); add it on the bank profile.`);
  }

  const authority = rowsOf(pick(bankV, 'authority', 'delegated authority')).map((r) => {
    const [role, may, mayNot] = cellsOf(r, [['role'], ['may'], ['may_not', 'may not']]);
    return { role: cell(role), may: listOf(may!), may_not: listOf(mayNot!) };
  });

  const h = pick(bankV, 'hierarchy', 'source hierarchy');
  const hierarchy = Array.isArray(h) ? h.map(cell).filter(Boolean) : cell(h).split(/\s*(?:→|->|>|,)\s*/).map((x) => x.trim()).filter(Boolean);

  const body: Record<string, unknown> = {
    name,
    entity,
    jurisdiction: cell(pick(id, 'jurisdiction')),
    currency: cell(pick(id, 'currency')),
    time_zone: cell(pick(id, 'time zone', 'timezone')),
    calendar: { name: `${entity || name} calendar`, weekend_days: weekend.days, ...(workingHours ? { working_hours: workingHours } : {}), holidays },
    queues,
    internal_due_times: dueTimes,
    delegated_authority: authority,
    source_hierarchy: hierarchy,
  };
  const parsed = BankProfileBody.safeParse(body);
  if (!parsed.success) for (const i of parsed.error.issues) problems.push(`Bank profile ${i.path.join('.') || ''}: ${i.message}`.replace(' :', ':'));
  else problems.push(...bankProfileProblems(parsed.data).map((p) => `Bank profile: ${p}`));
  if (!profileKey) problems.push('Bank profile: no profile key and no entity to make one from.');
  return { profileKey, body };
}

function readRegulations(v: unknown, problems: string[]): DesignRegulation[] {
  const out: DesignRegulation[] = [];
  const ids = new Set<string>();
  for (const row of rowsOf(v)) {
    // Positional rows are the preview's columns: [title, jurisdiction, version, effective, issuer, status], with an id first
    // when there are seven or more cells and a source last when there are eight.
    const arr = Array.isArray(row) ? row.map(str) : null;
    const named = ['regulationId', 'regulation_id', 'id'];
    const [rid, title, jurisdiction, version, effective, issuer, status, source] = arr
      ? arr.length >= 7
        ? [arr[0]!, arr[1]!, arr[2]!, arr[3]!, arr[4]!, arr[5]!, arr[6]!, arr[7] ?? '']
        : ['', arr[0] ?? '', arr[1] ?? '', arr[2] ?? '', arr[3] ?? '', arr[4] ?? '', arr[5] ?? '', '']
      : cellsOf(row, [named, ['title'], ['jurisdiction'], ['version'], ['effective'], ['issuer'], ['status'], ['source']]);
    const t = cell(title);
    if (!t) {
      problems.push('Regulations: a row has no title; it is left out.');
      continue;
    }
    const jur = cell(jurisdiction).toUpperCase();
    if (!ISO_JURISDICTION.test(jur)) {
      problems.push(`Regulation “${t}”: “${str(jurisdiction)}” is not an ISO jurisdiction (US, IN, US-CA); it is left out.`);
      continue;
    }
    let id = cell(rid);
    const idGiven = !!id;
    if (idGiven && !REGULATION_ID.test(id)) {
      problems.push(`Regulation “${t}”: the id “${id}” uses characters an id can't have; it is left out.`);
      continue;
    }
    if (!idGiven) {
      const base = `${jur}-${upperSlug(cell(issuer)) || 'REG'}`.slice(0, 80);
      id = base;
      for (let i = 2; ids.has(id.toLowerCase()); i++) id = `${base}-${i}`;
    }
    if (ids.has(id.toLowerCase())) {
      problems.push(`Regulation “${t}”: the id ${id} is used twice in the file; the second is left out.`);
      continue;
    }
    ids.add(id.toLowerCase());
    out.push({
      regulationId: id,
      idGiven,
      title: t,
      jurisdiction: jur,
      version: cell(version) || 'current',
      effective: cell(effective) || 'current',
      issuer: cell(issuer) || 'unknown',
      status: cell(status) || 'current',
      // "Where it can be read": the citation, which is the title's part before its " · " name.
      source: cell(source) || t.split(' · ')[0]!.trim(),
    });
  }
  return out;
}

/** A kind of rule in the design's words ("must", "obligation", "must not", "may", "definition"); null when it says none. */
function kindOf(text: string): DesignRule['kind'] {
  const t = text.trim().toLowerCase();
  if (/^(obligation|must|shall|required)$/.test(t)) return 'obligation';
  if (/^(prohibition|must not|shall not|never)$/.test(t)) return 'prohibition';
  if (/^(permission|may|allowed)$/.test(t)) return 'permission';
  if (/^(definition|defines)$/.test(t)) return 'definition';
  return null;
}

/** D-215: the library kind in the design's words ("business rule", "business_rule", "policy", "regulation"); null when it isn't one. */
function libraryKindOf(text: string): LibraryRuleKind | null {
  const t = normKey(text);
  return t === 'businessrule' ? 'business_rule' : t === 'policy' ? 'policy' : t === 'regulation' ? 'regulation' : null;
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const realDate = (s: string) => DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
/** An object row's own value for a field (array rows are positional and carry only the first six columns). */
const rawOf = (row: unknown, ...names: string[]) => (isObj(row) ? pick(row, ...names) : undefined);

/**
 * D-215 (design D-215, 2 Dec 2026): what the policy library export (C1) needs per rule, when the design gives it:
 * kind, issuer, jurisdiction, subject, scope, the regulation it implements, the condition and the in-force date. A value
 * that isn't valid is left out with a problem in plain words; the rest of the rule is still read.
 */
function readRuleLibrary(row: unknown, key: string, kindCell: string, problems: string[]) {
  const library: DesignRuleLibrary = {};
  let requirementType: DesignRule['kind'] = null;
  const explicitType = cell(rawOf(row, 'requirement_type', 'requirementType', 'requirement type', 'modality'));
  if (explicitType) {
    requirementType = kindOf(explicitType);
    if (!requirementType) problems.push(`Rule ${key}: “${explicitType}” is not a requirement type (obligation, prohibition, permission or definition); the PM chooses it.`);
  }
  const libraryKind = cell(rawOf(row, 'library_kind', 'libraryKind', 'rule_kind'));
  for (const k of [kindCell, libraryKind].filter(Boolean)) {
    // "kind" is the library kind (business rule, policy, regulation); the requirement type's words are read there too.
    const lk = libraryKindOf(k);
    if (lk) library.kind ??= lk;
    else if (k === kindCell && kindOf(k)) requirementType ??= kindOf(k);
    else problems.push(`Rule ${key}: “${k}” is not a kind of rule (business rule, policy or regulation) or a requirement type (obligation, prohibition, permission or definition); it is left out.`);
  }
  const issuer = cell(rawOf(row, 'issuer')).toLowerCase();
  if (issuer) {
    if ((LIBRARY_ISSUERS as readonly string[]).includes(issuer)) library.issuer = issuer as DesignRuleLibrary['issuer'];
    else problems.push(`Rule ${key}: issuer “${issuer}” is not federal, state or bank; it is left out.`);
  }
  const jurisdiction = cell(rawOf(row, 'jurisdiction')).toUpperCase();
  if (jurisdiction) {
    if (isIsoJurisdiction(jurisdiction)) library.jurisdiction = jurisdiction;
    else problems.push(`Rule ${key}: jurisdiction “${jurisdiction}” is not an ISO 3166 code (US, or US-NY for a state); it is left out.`);
  }
  const subject = cell(rawOf(row, 'subject')).toLowerCase();
  if (subject) {
    if ((LIBRARY_SUBJECTS as readonly string[]).includes(subject)) library.subject = subject as DesignRuleLibrary['subject'];
    else problems.push(`Rule ${key}: subject “${subject}” is not case or party; it is left out.`);
  }
  const scopeRaw = rawOf(row, 'scope');
  if (isObj(scopeRaw) || cell(scopeRaw) !== '') {
    const scope = LibraryScope.safeParse(isObj(scopeRaw) ? scopeRaw : { process: str(scopeRaw).toLowerCase().replace(/[\s-]+/g, '_') });
    if (scope.success) library.scope = scope.data;
    else problems.push(`Rule ${key}: scope ${JSON.stringify(scopeRaw)} is not a library scope ({"process": one of ${LIBRARY_PROCESSES.join(', ')}}, with optional customer_types, product_lines and channels); it is left out.`);
  }
  const implemented = cell(rawOf(row, 'implements_regulation', 'implementsRegulation', 'implements'));
  if (implemented) {
    if (REGULATION_ID.test(implemented)) library.implementsRegulation = implemented;
    else problems.push(`Rule ${key}: “${implemented}” is not a regulation id; the regulation it implements is left out.`);
  }
  let condition: DesignRule['condition'] = null;
  const conditionRaw = rawOf(row, 'condition');
  if (conditionRaw === null) condition = { value: null };
  else if (isObj(conditionRaw)) {
    const c = ClauseCondition.safeParse(conditionRaw);
    if (c.success) condition = { value: c.data };
    else problems.push(`Rule ${key}: the condition is not a clause-condition.v1 predicate (${c.error.issues[0]?.message ?? 'invalid'}); it is left out.`);
  } else if (conditionRaw !== undefined) {
    const s = str(conditionRaw).toLowerCase();
    if (/^always( within its process)?$/.test(s)) condition = { value: null };
    else if (cell(conditionRaw)) problems.push(`Rule ${key}: the condition “${str(conditionRaw)}” is not null (always within its process) or a clause-condition.v1 predicate; it is left out.`);
  }
  const from = cell(rawOf(row, 'in_force_from', 'inForceFrom', 'in force from', 'effective_from', 'effective from'));
  let inForceFrom: string | null = null;
  if (from) {
    if (realDate(from)) inForceFrom = from;
    else problems.push(`Rule ${key}: in_force_from “${from}” is not a date (YYYY-MM-DD); it is left out.`);
  }
  return { library, requirementType, condition, inForceFrom };
}

function readRules(v: unknown, problems: string[]): DesignRule[] {
  const out: DesignRule[] = [];
  const keys = new Set<string>();
  for (const row of rowsOf(v)) {
    const [id, text, applies, source, status, kind] = cellsOf(row, [['id', 'ruleKey', 'rule_key', 'rule id'], ['text', 'rule', 'requirement'], ['applies', 'applies when', 'when'], ['source'], ['status'], ['kind', 'type', 'kind of rule']]);
    const key = cell(id);
    const t = cell(text);
    if (!key || !PROJECT_POLICY_ID_PATTERN.test(key)) {
      problems.push(`Rule “${key || t.slice(0, 60)}”: “${key}” is not a rule id (letters, digits, dots, hyphens and underscores, up to 80); it is left out.`);
      continue;
    }
    if (!t) {
      problems.push(`Rule ${key}: it has no text; it is left out.`);
      continue;
    }
    if (keys.has(key)) {
      problems.push(`Rule ${key}: it is in the file twice; the second is left out.`);
      continue;
    }
    keys.add(key);
    const meta = readRuleLibrary(row, key, cell(kind), problems);
    out.push({ ruleKey: key, text: t, applies: cell(applies), source: cell(source), status: cell(status), kind: meta.requirementType, library: meta.library, condition: meta.condition, inForceFrom: meta.inForceFrom });
  }
  return out;
}

function readSops(v: unknown, problems: string[]): DesignSop[] {
  const out: DesignSop[] = [];
  const ids = new Set<string>();
  for (const row of rowsOf(v)) {
    const [id, title, kind, version, steps] = cellsOf(row, [['sopId', 'sop_id', 'id'], ['title'], ['kind', 'type'], ['version'], ['steps']]);
    const sopId = cell(id);
    if (!SOP_ID.test(sopId)) {
      problems.push(`SOP “${sopId || cell(title)}”: “${sopId}” is not an SOP id (capitals, digits and hyphens); it is left out.`);
      continue;
    }
    if (ids.has(sopId)) {
      problems.push(`SOP ${sopId}: it is in the file twice; the second is left out.`);
      continue;
    }
    ids.add(sopId);
    const n = /^\d{1,4}$/.test(cell(steps)) ? Number(cell(steps)) : null;
    out.push({ sopId, title: cell(title) || sopId, kind: cell(kind), version: cell(version), steps: n });
  }
  return out;
}

function readData(v: unknown, notes: string[]): DesignData | null {
  if (!isObj(v)) return null;
  const text = {
    environment: cell(pick(v, 'environment', 'environment id')),
    environmentVersion: cell(pick(v, 'environment version')),
    datasetAlias: cell(pick(v, 'dataset alias', 'dataset')),
    datasetVersion: cell(pick(v, 'dataset version')),
  };
  const environmentId = firstId(text.environment, ENVIRONMENT_ID);
  const environmentVersion = versionNumber(text.environmentVersion);
  const datasetAlias = firstId(text.datasetAlias, DATASET_ALIAS);
  const dv = versionNumber(text.datasetVersion);
  if (text.environment && !environmentId) notes.push(`Environment: “${text.environment}” is not an environment id.`);
  if (text.datasetAlias && !datasetAlias) notes.push(`Dataset: “${text.datasetAlias}” is not a dataset name.`);
  if (text.datasetVersion && !dv) notes.push(`Dataset version: “${text.datasetVersion}” is not a version number; the newest version Studio has sent for the dataset is used, if there is one.`);
  return { environmentId, environmentVersion, datasetAlias, datasetVersion: dv ? Number(dv) : null, text };
}

function readTables(values: Record<string, unknown>, tabs: unknown[]): DesignTable[] {
  const tableTabs = tabs.filter((t) => isObj(t) && normKey(str(pick(t, 'widget'))) === 'tableeditor') as Record<string, unknown>[];
  const specs = tableTabs.length
    ? tableTabs.map((t) => ({
        tabKey: str(pick(t, 'key')),
        title: str(pick(t, 'title')) || str(pick(t, 'key')),
        columns: rowsOf(pick(t, 'columns')).filter(isObj).map((c) => ({ key: str(pick(c, 'key')), label: str(pick(c, 'label')) || str(pick(c, 'key')) })),
      }))
    : 'escalation' in values
      ? [{ tabKey: 'escalation', title: 'Escalation matrix', columns: [] as { key: string; label: string }[] }]
      : [];
  return specs
    .filter((s) => s.tabKey && Array.isArray(values[s.tabKey]))
    .map((s) => ({
      ...s,
      rows: rowsOf(values[s.tabKey]).map((r) => (Array.isArray(r) ? r.map(str) : isObj(r) && s.columns.length ? s.columns.map((c) => str(pick(r, c.key, c.label))) : [])).filter((r) => r.some(Boolean)),
    }));
}

/** The banks a bundle holds setup values for (setup_values.<BANK>); empty for a single bank's file. Pure. */
export function designSetupBanks(file: unknown): string[] {
  const sv = pick(file, 'setup_values');
  return isObj(sv) ? Object.keys(sv) : [];
}

/** Reads a design file into what the setup sections hold, with notes and problems per part. Pure. */
export function readDesignSetup(file: unknown, bank?: string | null): DesignReadResult {
  const banks = designSetupBanks(file);
  if (!isObj(file)) return { ok: false, problem: 'The file is not design setup values: expected a JSON object.', banks };
  let root: Record<string, unknown>;
  let chosen: string | null = null;
  if (banks.length) {
    chosen = bank && banks.includes(bank) ? bank : banks.length === 1 ? banks[0]! : null;
    if (!chosen) return { ok: false, problem: bank ? `The bundle has no setup values for ${bank}.` : `The bundle has setup values for ${banks.length} banks (${banks.join(', ')}): choose one.`, banks };
    const entry = (pick(file, 'setup_values') as Record<string, unknown>)[chosen];
    if (!isObj(entry)) return { ok: false, problem: `The bundle's setup values for ${chosen} are not an object.`, banks };
    root = isObj(entry.values) ? entry : { values: entry };
  } else if (isObj(file.values)) {
    root = file;
  } else {
    return { ok: false, problem: 'The file has no setup values: expected "values", or "setup_values" in a bundle.', banks };
  }
  const designRun = str(pick(root, 'design_run') ?? pick(file, 'design_run', 'design_run_id', 'run_id'));
  if (!DESIGN_RUN.test(designRun)) return { ok: false, problem: 'The file does not say which design run it comes from ("design_run").', banks };
  const fam = pick(root, 'family') ?? pick(file, 'family');
  const family = isObj(fam) && str(pick(fam, 'id')) ? { id: str(pick(fam, 'id')), version: Number(pick(fam, 'version')) || 1 } : null;
  const tabs = rowsOf(pick(root, 'setup_tabs') ?? pick(file, 'setup_tabs'));
  const values = root.values as Record<string, unknown>;

  const notes = Object.fromEntries(DESIGN_PARTS.map((p) => [p, [] as string[]])) as Record<DesignPart, string[]>;
  const problems = Object.fromEntries(DESIGN_PARTS.map((p) => [p, [] as string[]])) as Record<DesignPart, string[]>;
  const setup: DesignSetup = {
    designRun,
    bank: chosen,
    family,
    profile: readProfile(pick(values, 'bank', 'profile'), notes.profile, problems.profile),
    regulations: readRegulations(pick(values, 'regulations'), problems.regulations),
    rules: readRules(pick(values, 'rules'), problems.rules),
    sops: readSops(pick(values, 'sops', 'procedures'), problems.sops),
    tables: readTables(values, tabs),
    data: readData(pick(values, 'data', 'environment'), notes.data),
    notes,
    problems,
  };
  return { ok: true, setup, banks };
}
