/**
 * D-198 (Studio v6, the time layer; studio-v6-contracts-proposal draft 2 §2 and §5, agreed 3 Dec 2026). A case's script in
 * shape v2 (one case's entry of a dataset version's scripts.json v2, without case_id), the timeline Studio computes for
 * it, and the checks Authoring runs on them:
 * - Studio's script reaches the RL Gym exactly as Studio gave it (pinned by the manifest's script_sha256);
 * - a PM's override for one task is checked whole here;
 * - the shape is Studio's case-script v2 schema (contracts/schemas/case-script.v2.schema.json, shared 3 Dec). Studio's own
 *   script is checked by that schema's rules, members it doesn't name aside (Studio validated and pinned it), so Authoring
 *   refuses nothing Studio's import takes beyond a horizon that isn't a real date and time and text that is only spaces.
 *   A PM's override is checked by the schema plus Authoring's limits (only the members the schema names, sizes, a delay
 *   of at most 100,000, and a call that says something);
 * - every script's operations are the template's tools and none the template refuses;
 * - the case's clock (Studio's `clock_now`, with an offset) is a time in the task profile's time zone, and is exported as
 *   that local time without the offset (the RL Gym sends the zone at reset).
 * A leaf module: no other template-profile module is imported at run time.
 */

/** A delay: exactly one of minutes, hours or business days (counted on the bank's calendar). */
export interface CaseScriptDelay {
  minutes?: number;
  hours?: number;
  business_days?: number;
}
/** A change due later: the same row's outcome and/or fields change, or a record of the case comes into view. */
export interface CaseScriptChange {
  after: CaseScriptDelay;
  outcome?: string;
  fields?: Record<string, unknown>;
  reveal?: { collection: string; id: string };
}
/** How one matching call is answered. A bare string is shorthand for `{outcome}`. */
export interface CaseScriptCall {
  reply?: string;
  outcome?: string;
  fields?: Record<string, unknown>;
  then?: CaseScriptChange[];
}
export interface CaseScriptEntry {
  operation: string;
  match?: Record<string, unknown>;
  calls?: (string | CaseScriptCall)[];
  otherwise?: string | CaseScriptCall;
  note?: string;
}
export interface CaseScriptV2 {
  script_version: 2;
  clock?: { horizon?: string };
  scripts: CaseScriptEntry[];
}

/** A scripted reveal (Studio, 3 Dec): the record comes into view this long after the agent calls this operation. */
export interface CaseTimelineReveal {
  operation: string;
  after: CaseScriptDelay;
}

/** Studio's timeline of a case, computed by the engine's own visibility rule (§5 item 2). */
export interface CaseTimeline {
  now: string;
  horizon: string;
  /** The case's bank zone: Studio gives the case's times in it, and counts business days by the bank's calendar. */
  time_zone?: string;
  /**
   * Records that arrive after now. A scripted reveal's `at` is the earliest it can come (the operation called at the
   * case's now, plus the delay). A record that also arrives on its own is listed again at that time, without revealed_by.
   */
  later: { collection: string; id: string; kind?: string; label?: string; at: string; revealed_by?: CaseTimelineReveal }[];
  restricted: { collection: string; id: string; scope?: string; kind?: string; label?: string; dated_on?: string }[];
}

/** One case of a dataset version's verified scripts, as Authoring stores it. */
export interface CaseScriptsEntry {
  /** Studio's `clock_now`, with its offset, as pinned in the manifest. */
  clockNow?: string;
  scriptSha256?: string;
  script?: CaseScriptV2;
  timeline?: CaseTimeline;
}
/**
 * A dataset version's case scripts (only a version whose manifest pins them, the time layer, has one): `waiting` until
 * Authoring has fetched and verified them, `refused` when what Studio served didn't match its pins.
 */
export interface CaseScriptsView {
  state: 'waiting' | 'loaded' | 'refused';
  note?: string | null;
  checkedAt?: string | null;
  cases?: Record<string, CaseScriptsEntry>;
}

/** A PM's (or Admin's) script for one case of one task, in place of the dataset's (owner answer 5(a)). */
export interface CaseScriptOverride {
  script: CaseScriptV2;
  sha256: string;
  byId: string;
  at: string;
}
/** By the task case's id. */
export type CaseScriptOverrides = Record<string, CaseScriptOverride>;

/** Members a script never has, at any depth: Studio's import refuses them (answer-key content). */
export const CASE_SCRIPT_REFUSED_MEMBERS = ['answer', 'expected', 'key', 'keys'] as const;
/** A PM's override at most (characters of its JSON). */
export const CASE_SCRIPT_MAX_CHARS = 100_000;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const DELAY_UNITS = ['minutes', 'hours', 'business_days'] as const;
const LIMITS = { scripts: 200, calls: 50, then: 20, text: 2000, id: 200 };

const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const OFFSET_DATETIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?:(:\d{2})(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
/** A real local date and time (no 30 February, no 24:00), seconds included. */
const realLocal = (s: string) => LOCAL.test(s) && new Date(Date.parse(`${s}Z`)).toISOString().slice(0, 19) === s;

/** A date and time with an offset (Studio's `clock_now`, a horizon, a timeline's times). */
export function isOffsetDateTime(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = OFFSET_DATETIME.exec(v);
  return !!m && realLocal(`${m[1]}${m[2] ?? ':00'}`) && !Number.isNaN(Date.parse(v));
}

/** The local date and time a time zone shows at an instant (YYYY-MM-DDTHH:MM:SS). Throws on an unknown zone. */
function localIn(instant: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(instant));
  const part = (k: string) => parts.find((p) => p.type === k)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:${part('second')}`;
}

/**
 * The case's clock as the RL Gym takes it (local, no offset), or null: Studio's `clock_now` minus its offset, when that
 * offset is the profile's time zone's at that moment (for example -04:00 for America/New_York in June). Otherwise
 * dropping the offset would move the clock, so the case gets none and the task's checks say why.
 */
export function caseClockLocal(clockNow: string, timeZone: string): string | null {
  if (!isOffsetDateTime(clockNow)) return null;
  const m = OFFSET_DATETIME.exec(clockNow)!;
  const local = `${m[1]}${m[2] ?? ':00'}`;
  try {
    return localIn(Date.parse(clockNow), timeZone) === local ? local : null;
  } catch {
    return null;
  }
}

/** The time zone of a confirmed profile's body (contracts-e022 §6), or null. */
export const profileTimeZone = (body: unknown): string | null => (isObj(body) && str(body.time_zone) ? str(body.time_zone) : null);

/** The members named `answer`, `expected`, `key` or `keys` anywhere in a value, by path. */
function refusedMembers(v: unknown, path: string, out: string[]) {
  if (out.length >= 5) return;
  if (Array.isArray(v)) v.forEach((x, i) => refusedMembers(x, `${path}[${i}]`, out));
  else if (isObj(v))
    for (const [k, x] of Object.entries(v)) {
      if ((CASE_SCRIPT_REFUSED_MEMBERS as readonly string[]).includes(k)) out.push(`${path}.${k}`);
      refusedMembers(x, `${path}.${k}`, out);
    }
}

export interface CaseScriptCheckOptions {
  /**
   * A PM's override: the schema plus Authoring's limits (sizes, and a call that says something). Without it, Studio's own
   * script is checked by the schema alone, unknown members aside (Studio validated and pinned it).
   */
  strict?: boolean;
  /** The template's tools (null: it declares none). Undefined: not checked. */
  tools?: string[] | null;
  /** Operations the template refuses the agent: the environment answers `denied` before any script. */
  refused?: Set<string>;
}

/** What is wrong with a v2 script, in plain words; [] when nothing is. */
export function caseScriptV2Problems(v: unknown, opts: CaseScriptCheckOptions = {}): string[] {
  const problems: string[] = [];
  if (!isObj(v)) return ['the script is not an object'];
  const unknown = (o: Record<string, unknown>, allowed: readonly string[], at: string) => {
    if (!opts.strict) return;
    const extra = Object.keys(o).filter((k) => !allowed.includes(k));
    if (extra.length) problems.push(`${at} has ${extra.map((k) => `"${k}"`).join(', ')}, which a script doesn't take`);
  };
  if (v.script_version !== 2) problems.push('script_version must be 2');
  unknown(v, ['script_version', 'clock', 'scripts'], 'the script');
  if (v.clock !== undefined) {
    if (!isObj(v.clock)) problems.push('clock must be an object ({"horizon": …})');
    else {
      unknown(v.clock, ['horizon'], 'clock');
      if (v.clock.horizon !== undefined && !isOffsetDateTime(v.clock.horizon)) problems.push('clock.horizon must be a date and time with its offset (2026-06-14T18:00:00-04:00)');
    }
  }
  const refusedAt: string[] = [];
  refusedMembers(v, 'script', refusedAt);
  if (refusedAt.length) problems.push(`a script never carries a member named ${CASE_SCRIPT_REFUSED_MEMBERS.join(', ')} (answer-key content): ${refusedAt.join(', ')}`);
  if (!Array.isArray(v.scripts)) return [...problems, 'scripts must be a list'];
  // Authoring's own limits, on a PM's override only: the schema sets none.
  const over = (n: number, max: number) => !!opts.strict && n > max;
  if (over(v.scripts.length, LIMITS.scripts)) problems.push(`at most ${LIMITS.scripts} scripts`);
  const fieldsOk = (f: unknown) => isObj(f) && Object.values(f).every((x) => x === null || ['string', 'number', 'boolean'].includes(typeof x));
  const outcomeOrCall = (x: unknown, at: string) => {
    if (typeof x === 'string') {
      if (!x.trim() || over(x.length, LIMITS.id)) problems.push(`${at} must be an outcome value or a call`);
      return;
    }
    if (!isObj(x)) return problems.push(`${at} must be an outcome value or a call`);
    unknown(x, ['reply', 'outcome', 'fields', 'then'], at);
    if (x.reply !== undefined && (typeof x.reply !== 'string' || !x.reply.length || over(x.reply.length, LIMITS.text))) problems.push(`${at}.reply must be text`);
    if (x.outcome !== undefined && (!str(x.outcome) || over((x.outcome as string).length, LIMITS.id))) problems.push(`${at}.outcome must be an outcome value`);
    if (x.fields !== undefined && !fieldsOk(x.fields)) problems.push(`${at}.fields must be an object of values (text, numbers, true/false or null)`);
    if (opts.strict && x.reply === undefined && x.outcome === undefined && x.fields === undefined && x.then === undefined) problems.push(`${at} says nothing (give an outcome, a reply, fields or what happens later)`);
    if (x.then === undefined) return;
    if (!Array.isArray(x.then) || over(x.then.length, LIMITS.then)) return problems.push(`${at}.then must be a list${opts.strict ? ` of at most ${LIMITS.then} changes` : ' of changes'}`);
    x.then.forEach((t, k) => {
      const tat = `${at}.then[${k}]`;
      if (!isObj(t)) return problems.push(`${tat} must be an object`);
      unknown(t, ['after', 'outcome', 'fields', 'reveal'], tat);
      if (!delayOk(t.after, opts.strict)) problems.push(`${tat}.after must be one of {"minutes": n}, {"hours": n} or {"business_days": n}, n a whole number from 0${opts.strict ? ' to 100,000' : ''}`);
      if (t.outcome !== undefined && (!str(t.outcome) || over((t.outcome as string).length, LIMITS.id))) problems.push(`${tat}.outcome must be an outcome value`);
      if (t.fields !== undefined && !fieldsOk(t.fields)) problems.push(`${tat}.fields must be an object of values (text, numbers, true/false or null)`);
      if (t.reveal !== undefined) {
        if (!isObj(t.reveal) || !str(t.reveal.collection) || !str(t.reveal.id)) problems.push(`${tat}.reveal must be {"collection": …, "id": …}`);
        else unknown(t.reveal, ['collection', 'id'], `${tat}.reveal`);
      }
      if (t.outcome === undefined && t.fields === undefined && t.reveal === undefined) problems.push(`${tat} changes nothing (give an outcome, fields or a reveal)`);
    });
  };
  v.scripts.forEach((s, i) => {
    const at = `scripts[${i}]`;
    if (!isObj(s)) return problems.push(`${at} must be an object`);
    unknown(s, ['operation', 'match', 'calls', 'otherwise', 'note'], at);
    const op = str(s.operation);
    if (!op || over(op.length, LIMITS.id)) problems.push(`${at}.operation must name the tool`);
    else if (opts.tools === null) problems.push(`${at}: this template declares no tools, so a case has no scripted outcomes`);
    else if (opts.tools && !opts.tools.includes(op)) problems.push(`${at}: ${op} is not one of the template’s tools`);
    else if (opts.refused?.has(op)) problems.push(`${at}: the agent may not perform ${op}; the environment refuses it before any script`);
    if (s.match !== undefined && !isObj(s.match)) problems.push(`${at}.match must be the argument values a call carries ({"report_id": "R-7"})`);
    if (s.calls !== undefined) {
      if (!Array.isArray(s.calls) || over(s.calls.length, LIMITS.calls)) problems.push(`${at}.calls must be a list${opts.strict ? ` of at most ${LIMITS.calls} calls` : ' of calls'}`);
      else s.calls.forEach((c, j) => outcomeOrCall(c, `${at}.calls[${j}]`));
    }
    if (s.otherwise !== undefined) outcomeOrCall(s.otherwise, `${at}.otherwise`);
    if (s.calls === undefined && s.otherwise === undefined) problems.push(`${at} answers no call (give calls or otherwise)`);
    if (s.note !== undefined && (typeof s.note !== 'string' || over(s.note.length, LIMITS.text))) problems.push(`${at}.note must be text`);
  });
  if (opts.strict && JSON.stringify(v).length > CASE_SCRIPT_MAX_CHARS) problems.push(`the script is longer than ${CASE_SCRIPT_MAX_CHARS.toLocaleString('en-US')} characters`);
  return problems;
}

/** A delay as the schema has it: exactly one unit, a whole number from 0 (a PM's override: at most 100,000). */
function delayOk(d: unknown, strict = false): d is CaseScriptDelay {
  if (!isObj(d)) return false;
  const keys = Object.keys(d);
  const n = d[keys[0]!];
  return keys.length === 1 && (DELAY_UNITS as readonly string[]).includes(keys[0]!) && Number.isInteger(n) && (n as number) >= 0 && (!strict || (n as number) <= 100_000);
}

/** The operations a v2 script names (for the template's tool checks). */
export const caseScriptOperations = (v: unknown): string[] => (isObj(v) && Array.isArray(v.scripts) ? v.scripts.filter(isObj).map((s) => str(s.operation)).filter(Boolean) : []);

/** Studio's timeline of a case, or null when what is stored isn't one (malformed entries are left out). */
export function caseTimelineOf(v: unknown): CaseTimeline | null {
  if (!isObj(v) || !str(v.now) || !str(v.horizon)) return null;
  const opt = (x: Record<string, unknown>, k: string) => (str(x[k]) ? { [k]: str(x[k]) } : {});
  // A scripted reveal is {operation, after} (Studio, 3 Dec); one that isn't is left out.
  const reveal = (r: unknown): { revealed_by?: CaseTimelineReveal } => (isObj(r) && str(r.operation) && delayOk(r.after) ? { revealed_by: { operation: str(r.operation), after: { ...r.after } } } : {});
  const later = (Array.isArray(v.later) ? v.later : [])
    .filter(isObj)
    .filter((x) => str(x.collection) && str(x.id) && str(x.at))
    .map((x) => ({ collection: str(x.collection), id: str(x.id), ...opt(x, 'kind'), ...opt(x, 'label'), at: str(x.at), ...reveal(x.revealed_by) }));
  const restricted = (Array.isArray(v.restricted) ? v.restricted : [])
    .filter(isObj)
    .filter((x) => str(x.collection) && str(x.id))
    .map((x) => ({ collection: str(x.collection), id: str(x.id), ...opt(x, 'scope'), ...opt(x, 'kind'), ...opt(x, 'label'), ...opt(x, 'dated_on') }));
  return { now: str(v.now), horizon: str(v.horizon), ...opt(v, 'time_zone'), later, restricted };
}

/** A stored case scripts view, or null when what is stored isn't one. */
export function caseScriptsViewOf(v: unknown): CaseScriptsView | null {
  if (!isObj(v) || !['waiting', 'loaded', 'refused'].includes(v.state as string)) return null;
  return v as unknown as CaseScriptsView;
}

/** A task's overrides as stored (entries that aren't one are left out). */
export function caseScriptOverridesOf(v: unknown): CaseScriptOverrides {
  if (!isObj(v)) return {};
  return Object.fromEntries(Object.entries(v).filter(([, o]) => isObj(o) && isObj(o.script) && /^[0-9a-f]{64}$/.test(str(o.sha256)))) as CaseScriptOverrides;
}

// ───────── In plain words, for the SME's timeline and the reviewer's read view ─────────

const UNIT_WORDS: Record<(typeof DELAY_UNITS)[number], [string, string]> = { minutes: ['minute', 'minutes'], hours: ['hour', 'hours'], business_days: ['business day', 'business days'] };

/** "36 hours", "2 business days". */
export function delayWords(d: unknown): string {
  if (!delayOk(d)) return 'later';
  const unit = Object.keys(d)[0] as (typeof DELAY_UNITS)[number];
  const n = d[unit] as number;
  return `${n} ${UNIT_WORDS[unit][n === 1 ? 0 : 1]}`;
}

/** A scripted reveal in words, as Studio suggests: "revealed 2 hours after evidence.request" ("right after" with no delay). */
export function revealWords(r: CaseTimelineReveal): string {
  return `revealed ${Object.values(r.after)[0] === 0 ? 'right' : delayWords(r.after)} after ${r.operation}`;
}

const valueWords = (v: unknown) => (v === '@now' ? 'the time it happens' : typeof v === 'string' ? v : JSON.stringify(v));
const fieldsWords = (f: unknown) => (isObj(f) && Object.keys(f).length ? Object.entries(f).map(([k, v]) => `${k} ${valueWords(v)}`).join(', ') : '');

/** One call's answer in words: what the call says, what it records, then what changes later. */
export function callWords(c: unknown): string {
  if (typeof c === 'string') return c.replace(/_/g, ' ');
  if (!isObj(c)) return '';
  const now = [c.reply !== undefined ? `answers “${String(c.reply)}”` : '', str(c.outcome) ? (c.reply !== undefined ? `records ${str(c.outcome).replace(/_/g, ' ')}` : str(c.outcome).replace(/_/g, ' ')) : '', fieldsWords(c.fields) ? `with ${fieldsWords(c.fields)}` : ''].filter(Boolean).join(', ');
  const later = (Array.isArray(c.then) ? c.then : []).filter(isObj).map((t) => {
    const what = [str(t.outcome) ? str(t.outcome).replace(/_/g, ' ') : '', fieldsWords(t.fields) ? `with ${fieldsWords(t.fields)}` : '', isObj(t.reveal) ? `${str(t.reveal.id)} (${str(t.reveal.collection).replace(/_/g, ' ')}) arrives` : ''].filter(Boolean).join(', ');
    return `after ${delayWords(t.after)}: ${what}`;
  });
  // An empty call ({}: the schema allows it) scripts nothing: the call is answered from the case's records.
  return [now, ...later].filter(Boolean).join('; ') || 'answers from the case’s records';
}

/** A script's tools in words: per tool and match, each call's answer, what every later call gets, and the note. */
export function caseScriptLines(script: unknown): { operation: string; match: string | null; calls: string[]; note: string | null }[] {
  if (!isObj(script) || !Array.isArray(script.scripts)) return [];
  return script.scripts.filter(isObj).map((s) => ({
    operation: str(s.operation),
    match: isObj(s.match) && Object.keys(s.match).length ? Object.entries(s.match).map(([k, v]) => `${k} ${valueWords(v)}`).join(', ') : null,
    calls: [...(Array.isArray(s.calls) ? s.calls.map((c, i) => `Call ${i + 1}: ${callWords(c)}`) : []), ...(s.otherwise !== undefined ? [`${Array.isArray(s.calls) && s.calls.length ? 'Every later call' : 'Every call'}: ${callWords(s.otherwise)}`] : [])],
    note: str(s.note) || null,
  }));
}
