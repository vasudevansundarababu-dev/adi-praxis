/**
 * Owner decision #113 (2 Jan 2027): a rule is a bank service. The Admin publishes any change to a published rule here,
 * once, from the Rule notebook's rule change file; it reaches grading with no task update, approval or re-export.
 * Only a new rule key goes through the task. The file is sent exactly as the notebook wrote it (its SHA-256 is the
 * idempotency key), from this console under the Admin's own session.
 */

export type RuleChangeLine = { rule: string; from: number; to: number; kind: string; summary: string; effectiveFrom: string | null; resultsChange: number };
export type RuleChangeFile = { sha256: string; text: string; lines: RuleChangeLine[]; ownerWords: string | null; bankCases: number | null };

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** Read the notebook's file; a file that is not one is refused in words, before anything is sent. */
export function readRuleChange(text: string): { ok: true; file: RuleChangeFile } | { ok: false; reason: string } {
  let body: unknown;
  try { body = JSON.parse(text); } catch { return { ok: false, reason: 'This file is not JSON. Choose the rule change file the Rule notebook wrote.' }; }
  if (!isRecord(body) || body.schema !== 'adi.rule-correction.draft') return { ok: false, reason: 'This is not a Rule notebook rule change file.' };
  if (typeof body.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(body.sha256)) return { ok: false, reason: 'The file has no SHA-256. Write it again from the Rule notebook.' };
  const rules = Array.isArray(body.rules) ? body.rules : [];
  if (!rules.length) return { ok: false, reason: 'The file names no rule version.' };
  const changed = isRecord(body.changed_results) ? body.changed_results : {};
  const lines: RuleChangeLine[] = [];
  for (const row of rules) {
    const version = isRecord(row) && isRecord(row.version) ? row.version : null;
    if (!isRecord(row) || !version || typeof row.rule_id !== 'string') return { ok: false, reason: 'A rule in the file has no id or version.' };
    const change = isRecord(version.change) ? version.change : {};
    const effective = isRecord(version.effective) ? version.effective : {};
    const moved = isRecord(changed[row.rule_id]) && Array.isArray((changed[row.rule_id] as Json).cases) ? ((changed[row.rule_id] as Json).cases as unknown[]).length : 0;
    lines.push({ rule: row.rule_id, from: Number(row.supersedes), to: Number(version.version), kind: String(change.kind ?? ''), summary: String(change.summary ?? ''),
      effectiveFrom: typeof effective.from === 'string' ? effective.from : null, resultsChange: moved });
  }
  const evidence = isRecord(body.evidence) ? body.evidence : {};
  return { ok: true, file: { sha256: body.sha256, text, lines, ownerWords: typeof body.owner_words === 'string' ? body.owner_words : null,
    bankCases: typeof evidence.bank_cases === 'number' ? evidence.bank_cases : null } };
}

/** What happened, in words, from Authoring's reply (published, refused with its reason, or pending to press again). */
export function ruleChangeReply(status: number, body: unknown): { ok: boolean; words: string; lines: string[] } {
  const b = isRecord(body) ? body : {};
  if ((status === 200 || status === 201) && b.state === 'published') {
    const gym = isRecord(b.rlgym) ? b.rlgym : {};
    const suites = Array.isArray(gym.suite_versions) ? gym.suite_versions.filter(isRecord) : [];
    const rules = Array.isArray(b.rules) ? b.rules.filter(isRecord).map((r) => `${String(r.rule)} version ${String(r.version)}`) : [];
    const lines = suites.map((s) => {
      const changes = isRecord(s.answer_key_changes) ? Object.values(s.answer_key_changes).filter(isRecord) : [];
      const cases = changes.reduce((n, c) => n + (Array.isArray(c.cases) ? c.cases.length : 0), 0);
      return `RL Gym suite version ${String(s.version ?? '?')}: answer key recomputed, ${cases} case result${cases === 1 ? '' : 's'} changed.`;
    });
    return { ok: true, words: `Published ${rules.length} rule change${rules.length === 1 ? '' : 's'} as library revision ${String(b.library_revision ?? '?')}${rules.length ? ` (${rules.join(', ')})` : ''}. No task, approval or export changes.`, lines };
  }
  if (b.state === 'refused') return { ok: false, words: `Refused: ${String(b.reason ?? b.code ?? 'no reason given')} Nothing changed.`, lines: [] };
  if (status === 503 || b.state === 'pending') return { ok: false, words: 'Sent, but the RL Gym has not answered yet. Press Publish again: the same file is sent again with the same key.', lines: [] };
  const message = typeof b.message === 'string' ? b.message : isRecord(b.error) && typeof b.error.message === 'string' ? b.error.message : `Authoring answered ${status}.`;
  return { ok: false, words: `${message} Nothing changed.`, lines: [] };
}
