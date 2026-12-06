import { caseScriptsViewOf, caseScriptV2Problems, caseTimelineOf, type CaseScriptsEntry, type CaseScriptsView, type CaseScriptV2 } from '@praxis/shared';
import type { Prisma } from '@prisma/client';
import type { Db, Tx } from '../db';
import { writeAudit, type AuditContext } from '../platform/audit';
import { jcsSha256 } from './jcs';
import type { StudioClient } from './studio-client';

/**
 * D-198 (Studio v6, the time layer; studio-v6-contracts-proposal draft 2 §5, agreed 3 Dec 2026; owner answer 5(a): one
 * source). A dataset version whose manifest pins case scripts (`cases[].script_sha256`, `cases[].clock_now`) gets a
 * `StudioCaseScripts` row, `waiting`, when the manifest arrives. Authoring then fetches the version's scripts from Studio
 * once (the worker, retried while Studio is down; a PM or Admin can load them again), checks every served case against
 * the manifest's pins, and keeps the verified copy. Pre-fill, the SME's timeline and the export read that copy and never
 * call Studio. Nothing served that disagrees with a pin is kept: the version's scripts are refused whole.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** The manifest's pins of a dataset version, or null when it pins none (no time layer). */
export interface CaseScriptPins {
  cases: Map<string, { scriptSha256?: string; clockNow?: string }>;
  caseIds: Set<string>;
}

export function caseScriptPinsOf(envelope: unknown): CaseScriptPins | null {
  const body = isObj(envelope) && isObj(envelope.body) ? envelope.body : null;
  const list = body && Array.isArray(body.cases) ? body.cases.filter(isObj) : [];
  const cases = new Map<string, { scriptSha256?: string; clockNow?: string }>();
  for (const c of list) {
    const id = str(c.case_id);
    const sha = typeof c.script_sha256 === 'string' ? c.script_sha256 : undefined;
    const clock = typeof c.clock_now === 'string' ? c.clock_now : undefined;
    if (id && (sha || clock)) cases.set(id, { ...(sha ? { scriptSha256: sha } : {}), ...(clock ? { clockNow: clock } : {}) });
  }
  if (!cases.size) return null;
  const caseIds = new Set<string>(body && Array.isArray(body.case_ids) ? body.case_ids.filter((x): x is string => typeof x === 'string') : []);
  return { cases, caseIds };
}

type Verified = { ok: true; cases: Record<string, CaseScriptsEntry> } | { ok: false; reason: string };

/**
 * Studio's answer against the manifest's pins. Every pinned script is served and hashes (JCS) to its pin; a served clock
 * is the pinned one; nothing is served that the manifest doesn't pin; no script carries answer-key members. A timeline is
 * kept as Studio computed it (a malformed one is left out: it is shown, never sent).
 */
export function verifyCaseScripts(pins: CaseScriptPins, alias: string, version: number, data: Record<string, unknown>): Verified {
  const refuse = (reason: string): Verified => ({ ok: false, reason });
  if (str(data.alias) !== alias || String(data.version ?? '') !== String(version)) return refuse(`Studio answered for ${String(data.alias)} version ${String(data.version)}, not ${alias} version ${version}`);
  if (!Array.isArray(data.cases)) return refuse('Studio’s answer has no list of cases');
  const served = new Map<string, Record<string, unknown>>();
  for (const [i, c] of data.cases.entries()) {
    if (!isObj(c) || !str(c.case_id)) return refuse(`case ${i + 1} of Studio’s answer has no case_id`);
    const id = str(c.case_id);
    if (served.has(id)) return refuse(`Studio served ${id} twice`);
    if (pins.caseIds.size && !pins.caseIds.has(id)) return refuse(`Studio served ${id}, which isn’t a case of the version`);
    served.set(id, c);
  }
  for (const [id, pin] of pins.cases) {
    const c = served.get(id);
    if (pin.scriptSha256) {
      if (!c || c.script === undefined) return refuse(`the manifest pins a script for ${id}, but Studio served none`);
      if (jcsSha256(c.script) !== pin.scriptSha256) return refuse(`${id}’s script doesn’t hash to the manifest’s script_sha256`);
      if (c.script_sha256 !== undefined && c.script_sha256 !== pin.scriptSha256) return refuse(`${id}’s served script_sha256 isn’t the manifest’s`);
    }
    if (c && c.clock_now !== undefined && c.clock_now !== pin.clockNow) return refuse(`${id}’s clock_now (${String(c.clock_now)}) isn’t the manifest’s (${pin.clockNow ?? 'none'})`);
  }
  for (const [id, c] of served) {
    const pin = pins.cases.get(id);
    if (c.script !== undefined && !pin?.scriptSha256) return refuse(`Studio served a script for ${id}, which the manifest doesn’t pin`);
    if (c.script !== undefined) {
      const problems = caseScriptV2Problems(c.script);
      if (problems.length) return refuse(`${id}’s script: ${problems[0]}`);
    }
  }
  const cases: Record<string, CaseScriptsEntry> = {};
  for (const [id, pin] of pins.cases) {
    const c = served.get(id);
    const timeline = c ? caseTimelineOf(c.timeline) : null;
    cases[id] = { ...(pin.clockNow ? { clockNow: pin.clockNow } : {}), ...(pin.scriptSha256 && c ? { scriptSha256: pin.scriptSha256, script: c.script as CaseScriptV2 } : {}), ...(timeline ? { timeline } : {}) };
  }
  // A case served with a timeline only (no clock or script to pin) keeps it, for the SME's view.
  for (const [id, c] of served)
    if (!cases[id]) {
      const timeline = caseTimelineOf(c.timeline);
      if (timeline) cases[id] = { timeline };
    }
  return { ok: true, cases };
}

/** Who loads: the worker (SYSTEM) or a PM or Admin. */
export type CaseScriptsActor = Omit<AuditContext, 'clientId'>;
export type CaseScriptsLoad = CaseScriptsView & { attempts: number };

type Next = { state: 'waiting' | 'loaded' | 'refused'; note: string | null; cases?: Record<string, CaseScriptsEntry> };
/** A load's slow step done: Studio asked and its answer checked (null `next`: the version was already loaded). */
export interface CaseScriptsPrepared {
  row: { id: string; clientId: string; datasetVersionId: string; state: string; note: string | null; attempts: number; checkedAt: Date | null; cases: unknown };
  alias: string;
  version: number;
  next: Next | null;
}

const loadedView = (r: { checkedAt: Date | null; attempts: number; cases: unknown }): CaseScriptsLoad => ({ state: 'loaded', note: null, checkedAt: r.checkedAt?.toISOString() ?? null, attempts: r.attempts, ...(isObj(r.cases) ? { cases: r.cases as Record<string, CaseScriptsEntry> } : {}) });

/**
 * The slow step of a load, outside any transaction: Studio is asked for the version's scripts and its answer is checked
 * against the manifest's pins. Null when the version has no case scripts. A loaded version isn't asked again: the pins
 * never change (a version's manifest is append-only), so a verified copy stays right.
 */
export async function prepareCaseScripts(db: Db, studio: StudioClient | null, datasetVersionId: string): Promise<CaseScriptsPrepared | null> {
  const found = await db.studioCaseScripts.findUnique({ where: { datasetVersionId }, include: { datasetVersion: { select: { alias: true, version: true, envelope: true } } } });
  if (!found) return null;
  const { datasetVersion, ...row } = found;
  const { alias, version, envelope } = datasetVersion;
  if (row.state === 'loaded') return { row, alias, version, next: null };
  const pins = caseScriptPinsOf(envelope);
  let next: Next;
  if (!pins) next = { state: 'refused', note: 'the manifest pins no case scripts' };
  else if (!studio) next = { state: 'waiting', note: 'Studio isn’t connected here (STUDIO_API_URL)' };
  else {
    const r = await studio.getCaseScripts(alias, version);
    if (!r.ok) next = { state: 'waiting', note: `Studio answered ${r.httpStatus ?? 'nothing'}: ${r.message}` };
    else {
      const v = verifyCaseScripts(pins, alias, version, r.data);
      next = v.ok ? { state: 'loaded', note: null, cases: v.cases } : { state: 'refused', note: v.reason };
    }
  }
  return { row, alias, version, next };
}

/**
 * The write of a load, in the caller's transaction, with its audit entry. `always` audits even a load that changes
 * nothing (a PM's or Admin's request); the worker's retries are audited only when the state or the note changes. A
 * version loaded meanwhile (the worker and a PM at once) is never set back.
 */
export async function recordCaseScripts(tx: Tx, p: CaseScriptsPrepared, audit: (i: { entityType: string; entityId: string; action: string; before?: unknown; after?: unknown }) => Promise<void>, always: boolean): Promise<CaseScriptsLoad> {
  const { row, alias, version } = p;
  const already = async (r: { checkedAt: Date | null; attempts: number; cases: unknown }) => {
    if (always) await audit({ entityType: 'StudioDatasetVersion', entityId: row.datasetVersionId, action: 'studio.case_scripts_loaded', before: { state: 'loaded' }, after: { alias, version, state: 'loaded', unchanged: true } });
    return loadedView(r);
  };
  if (!p.next) return already(row);
  const next = p.next;
  const now = new Date();
  const n = await tx.studioCaseScripts.updateMany({
    where: { id: row.id, state: { not: 'loaded' } },
    data: { state: next.state, note: next.note, attempts: { increment: 1 }, checkedAt: now, ...(next.cases ? { cases: next.cases as unknown as Prisma.InputJsonValue } : {}) },
  });
  const cur = await tx.studioCaseScripts.findUniqueOrThrow({ where: { id: row.id }, select: { checkedAt: true, attempts: true, cases: true } });
  if (!n.count) return already(cur);
  if (always || next.state !== row.state || next.note !== row.note || next.state === 'loaded')
    await audit({
      entityType: 'StudioDatasetVersion',
      entityId: row.datasetVersionId,
      action: `studio.case_scripts_${next.state}`,
      before: { state: row.state, note: row.note },
      after: { alias, version, state: next.state, note: next.note, attempt: cur.attempts, ...(next.cases ? { cases: Object.keys(next.cases).length, scripts: Object.values(next.cases).filter((c) => c.script).length } : {}) },
    });
  return { state: next.state, note: next.note, checkedAt: now.toISOString(), attempts: cur.attempts, ...(next.cases ? { cases: next.cases } : {}) };
}

/**
 * Fetches, verifies and stores one dataset version's case scripts (the worker's path; a PM's or Admin's request goes
 * through the command route with the same two steps). Returns the version's state, or null when it has no case scripts.
 */
export async function loadCaseScripts(db: Db, studio: StudioClient | null, datasetVersionId: string, actor: CaseScriptsActor): Promise<CaseScriptsLoad | null> {
  const p = await prepareCaseScripts(db, studio, datasetVersionId);
  if (!p) return null;
  if (!p.next && actor.actorType === 'SYSTEM') return loadedView(p.row);
  return db.$transaction((tx: Tx) => recordCaseScripts(tx, p, (i) => writeAudit(tx, { ...actor, clientId: p.row.clientId }, i), actor.actorType !== 'SYSTEM'));
}

/** How long the worker waits before trying a waiting version again: 1, 2, 4 … minutes, at most an hour. */
export const retryAfterMs = (attempts: number) => Math.min(2 ** Math.min(attempts, 6), 60) * 60_000;

/** The worker's job: every waiting version whose wait is over, one after another. Returns how many were tried. */
export async function loadWaitingCaseScripts(db: Db, studio: StudioClient | null, now = new Date()): Promise<number> {
  const waiting = await db.studioCaseScripts.findMany({ where: { state: 'waiting' }, select: { datasetVersionId: true, attempts: true, checkedAt: true }, orderBy: { createdAt: 'asc' }, take: 50 });
  let tried = 0;
  for (const w of waiting) {
    if (w.checkedAt && now.getTime() - w.checkedAt.getTime() < retryAfterMs(w.attempts)) continue;
    await loadCaseScripts(db, studio, w.datasetVersionId, { actorType: 'SYSTEM', actorId: 'case-scripts-load' });
    tried++;
  }
  return tried;
}

/** The case scripts of dataset versions, by version row id (for the task context). */
export async function caseScriptsByVersion(db: Db | Tx, datasetVersionIds: string[]): Promise<Map<string, CaseScriptsView>> {
  if (!datasetVersionIds.length) return new Map();
  const rows = await db.studioCaseScripts.findMany({ where: { datasetVersionId: { in: datasetVersionIds } }, select: { datasetVersionId: true, state: true, note: true, checkedAt: true, cases: true } });
  const out = new Map<string, CaseScriptsView>();
  for (const r of rows) {
    const view = caseScriptsViewOf({ state: r.state, note: r.note, checkedAt: r.checkedAt?.toISOString() ?? null, ...(r.state === 'loaded' && isObj(r.cases) ? { cases: r.cases } : {}) });
    if (view) out.set(r.datasetVersionId, view);
  }
  return out;
}
