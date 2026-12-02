import type { CandidateRule } from './policy';
import type { BankProfileBody, RegulationEntry } from './template-profile/v2-content';
import type { DesignRegulation, DesignRule, DesignSetup, DesignTable } from './design-import';

/**
 * E-030 "Import from design": how the design's values meet what the project already holds. The rule is the same for
 * every section: what the project already has wins, and the design only adds what is missing. Nothing here confirms,
 * approves or publishes anything; the PM still does. Pure.
 */

const BLANK = new Set(['', '—', '–', '-', 'n/a', 'na', 'none', 'null']);
/** A design cell's text, with the preview's "—" (and other empty markers) read as empty. */
export const designCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v).trim();
  return BLANK.has(s.toLowerCase()) ? '' : s;
};
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const lower = (s: string) => s.trim().toLowerCase();

/** The bank profile with the design's values added where the saved profile has none (the saved values stay). */
export function mergeBankProfile(saved: BankProfileBody, incoming: BankProfileBody): { body: BankProfileBody; added: string[] } {
  const added: string[] = [];
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  const calendar = { ...saved.calendar };
  if (!saved.calendar.working_hours && incoming.calendar.working_hours) {
    calendar.working_hours = incoming.calendar.working_hours;
    added.push('working hours');
  }
  const dates = new Set(saved.calendar.holidays.map((h) => h.date));
  const holidays = incoming.calendar.holidays.filter((h) => !dates.has(h.date));
  if (holidays.length) {
    calendar.holidays = [...saved.calendar.holidays, ...holidays];
    added.push(plural(holidays.length, 'holiday'));
  }

  const queueIds = new Set(saved.queues.map((q) => q.queue_id));
  const queues = incoming.queues.filter((q) => !queueIds.has(q.queue_id));
  if (queues.length) added.push(`${queues.length === 1 ? 'queue' : 'queues'} ${queues.map((q) => q.queue_id).join(', ')}`);

  const items = new Set(saved.internal_due_times.map((d) => lower(d.item)));
  const due = incoming.internal_due_times.filter((d) => !items.has(lower(d.item)));
  if (due.length) added.push(plural(due.length, 'internal due time'));

  const roles = new Set(saved.delegated_authority.map((a) => lower(a.role)));
  const authority = incoming.delegated_authority.filter((a) => !roles.has(lower(a.role)));
  if (authority.length) added.push(`authority for ${authority.map((a) => a.role).join(', ')}`);

  const sources = new Set(saved.source_hierarchy.map(lower));
  const hierarchy = incoming.source_hierarchy.filter((s) => !sources.has(lower(s)));
  if (hierarchy.length) added.push(plural(hierarchy.length, 'source', 'sources') + ' in the hierarchy');

  return {
    body: {
      ...saved,
      calendar,
      queues: [...saved.queues, ...queues],
      internal_due_times: [...saved.internal_due_times, ...due],
      delegated_authority: [...saved.delegated_authority, ...authority],
      source_hierarchy: [...saved.source_hierarchy, ...hierarchy],
    },
    added,
  };
}

/** A regulation's citation: its title's part before the " · " name ("31 CFR 1020.320 · U.S. bank SAR rule"). */
const citationOf = (title: string) => lower(title.split(' · ')[0] ?? title);
/** The text starts with the citation as a whole ("31 CFR 1020.320, Reports by banks…" cites 31 CFR 1020.320; …1020.3201 doesn't). */
const cites = (text: string, citation: string) => {
  const t = lower(text);
  return !!citation && t.startsWith(citation) && !/[a-z0-9]/.test(t.charAt(citation.length));
};

/**
 * The regulations library with the design's regulations added when the library doesn't hold them yet. A regulation is
 * already held when its id is there, or a held regulation's title or source starts with its citation. Added regulations are
 * "by reference": the design gives no text, and the PM can upload or paste it later.
 */
export function mergeRegulations(saved: RegulationEntry[], design: DesignRegulation[]): { regulations: RegulationEntry[]; added: DesignRegulation[]; kept: { regulation: DesignRegulation; as: string }[] } {
  const out = [...saved];
  const added: DesignRegulation[] = [];
  const kept: { regulation: DesignRegulation; as: string }[] = [];
  for (const d of design) {
    const c = citationOf(d.title);
    const held = out.find((e) => lower(e.regulationId) === lower(d.regulationId) && (d.idGiven || cites(e.title, c))) ?? out.find((e) => cites(e.title, c) || cites(e.source, c) || citationOf(e.title) === c);
    if (held) {
      kept.push({ regulation: d, as: held.regulationId });
      continue;
    }
    // A made-up id that another regulation already uses gets the next free number.
    let id = d.regulationId;
    for (let i = 2; out.some((e) => lower(e.regulationId) === lower(id)); i++) id = `${d.regulationId}-${i}`;
    const entry: RegulationEntry = { regulationId: id, title: d.title, jurisdiction: d.jurisdiction, version: d.version, effective: d.effective, issuer: d.issuer, status: d.status, source: d.source, byReference: true };
    out.push(entry);
    added.push({ ...d, regulationId: id });
  }
  return { regulations: out, added, kept };
}

/**
 * The design's table rows under the template section's columns. With the design's own columns, each is matched to the
 * section's column of the same key or label; without them, cells are taken in the section's column order. Empty cells
 * ("—") are left out of the row.
 */
export function designTableRows(table: DesignTable, fields: { key: string; label: string }[]): { rows: Record<string, string>[]; unmatched: string[] } {
  const unmatched: string[] = [];
  const target = table.columns.length
    ? table.columns.map((c) => {
        const f = fields.find((x) => norm(x.key) === norm(c.key)) ?? fields.find((x) => norm(x.label) === norm(c.label) || norm(x.label) === norm(c.key));
        if (!f) unmatched.push(c.label || c.key);
        return f?.key ?? null;
      })
    : fields.map((f) => f.key);
  const rows = table.rows.map((cells) => {
    const row: Record<string, string> = {};
    cells.forEach((v, i) => {
      const k = target[i];
      const t = designCell(v);
      if (k && t) row[k] = t;
    });
    return row;
  });
  return { rows: rows.filter((r) => Object.keys(r).length > 0), unmatched };
}

/** The saved rows with the design's rows added when their key (the first column, ignoring case) isn't there yet. */
export function mergeTableRows(saved: Record<string, unknown>[], incoming: Record<string, string>[], keyField: string): { rows: Record<string, unknown>[]; added: string[]; kept: string[] } {
  const keyOf = (r: Record<string, unknown>) => (r[keyField] === undefined || r[keyField] === null ? '' : String(r[keyField]).trim());
  const have = new Set(saved.map((r) => lower(keyOf(r))).filter(Boolean));
  const added: string[] = [];
  const kept: string[] = [];
  const rows = [...saved];
  for (const r of incoming) {
    const k = keyOf(r);
    if (k && have.has(lower(k))) {
      kept.push(k);
      continue;
    }
    if (k) have.add(lower(k));
    rows.push(r);
    added.push(k || '(no key)');
  }
  return { rows, added, kept };
}

/** A rule's opening line in the generated document: its id, then its words, as a numbered paragraph. */
export const designRuleQuote = (r: Pick<DesignRule, 'ruleKey' | 'text'>) => `${r.ruleKey}. ${r.text}`;
const appliesQuote = (r: Pick<DesignRule, 'applies'>) => `Applies when: ${r.applies}`;

/**
 * The policy document that holds the design's rules, so each rule quotes its words from a source the PM can open: one
 * numbered paragraph per rule, with when it applies and where the design says it comes from.
 */
export function designRulesDocument(setup: Pick<DesignSetup, 'designRun' | 'rules'>, entity: string): { title: string; text: string } {
  const title = `Design import: ${entity} rules`;
  const lines = [`# ${title}`, '', `The bank's rules as the design run ${setup.designRun} gives them (synthetic). Each rule is one numbered paragraph.`];
  for (const r of setup.rules) {
    lines.push('', designRuleQuote(r));
    if (r.applies) lines.push(appliesQuote(r));
    if (r.source) lines.push(`Source in the bank's documents: ${r.source}`);
    if (r.status) lines.push(`Status in the design: ${r.status}`);
  }
  return { title, text: `${lines.join('\n')}\n` };
}

/** A rule's title: its words, cut between words at 120 characters. */
function titleOf(text: string) {
  if (text.length <= 120) return text;
  const cut = text.slice(0, 120);
  const at = cut.lastIndexOf(' ');
  return `${(at > 40 ? cut.slice(0, at) : cut).replace(/[\s,;:.–—-]+$/, '')}…`;
}

/**
 * The candidate rule for a design row: its id exactly as given, its words as the requirement, "applies when" as the
 * condition text, and quotes from the generated document. The kind of rule is the design's when it gives one; otherwise
 * it is left for the PM (the rule then needs definition). Never ticked or approved here.
 */
export function designRuleCandidate(r: DesignRule): CandidateRule {
  const cite = (fieldPath: string, role: 'supports' | 'qualifies', quote: string) => ({ fieldPath, role, quote, page: null, chunkId: null, lineStart: null, lineEnd: null, confidence: null });
  return {
    ruleKey: r.ruleKey,
    title: titleOf(r.text),
    requirement: r.text,
    requirementType: r.kind ?? 'unknown',
    visibility: 'agent_visible',
    applicability: { universal: false, actors: [], actions: [], entities: [], channels: [], locales: [], jurisdictions: [], conditionText: r.applies || null },
    prerequisites: [],
    precedence: [],
    exceptions: { kind: 'none', items: [] },
    effective: { from: null, to: null, conditionText: null },
    evidenceNeeds: [],
    verificationHint: null,
    uncertainty: [],
    citations: [cite('requirement', 'supports', designRuleQuote(r)), ...(r.applies ? [cite('applicability.conditionText', 'qualifies', appliesQuote(r))] : [])],
  };
}
