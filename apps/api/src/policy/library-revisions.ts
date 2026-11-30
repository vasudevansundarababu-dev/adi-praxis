/**
 * E-012 §3.1 (owner, 28 Nov 2026): a library revision is the immutable, hashed, numbered snapshot of the project's
 * approved rules in the C1 format (one PolicyLibraryExport row: its exact bytes and their SHA-256, who published it and
 * when). This is the diff the revisions list shows against the revision before it. Pure.
 */
type LibRule = { rule_id: string; title?: string; versions?: { version: number; text_sha256?: string; condition?: unknown; effective?: unknown }[] };
type Lib = { rules?: LibRule[]; documents?: { document_id: string; document_version: number }[]; fact_catalog?: string };

export interface RevisionDiff {
  added: string[];
  removed: string[];
  /** Rules with new approved versions (each rule once, with the versions it gained). */
  changed: { ruleId: string; versions: number[] }[];
  documentsChanged: boolean;
  factCatalogChanged: boolean;
}

export function revisionDiff(prev: Lib | null, cur: Lib): RevisionDiff {
  const before = new Map((prev?.rules ?? []).map((r) => [r.rule_id, r]));
  const after = new Map((cur.rules ?? []).map((r) => [r.rule_id, r]));
  const added = [...after.keys()].filter((k) => !before.has(k)).sort();
  const removed = [...before.keys()].filter((k) => !after.has(k)).sort();
  const changed: RevisionDiff['changed'] = [];
  for (const [k, r] of after) {
    const b = before.get(k);
    if (!b) continue;
    const had = new Map((b.versions ?? []).map((v) => [v.version, JSON.stringify(v)]));
    const gained = (r.versions ?? []).filter((v) => had.get(v.version) !== JSON.stringify(v)).map((v) => v.version);
    if (gained.length) changed.push({ ruleId: k, versions: gained });
  }
  changed.sort((a, b) => a.ruleId.localeCompare(b.ruleId));
  const docKey = (l: Lib | null) => JSON.stringify((l?.documents ?? []).map((d) => `${d.document_id}@${d.document_version}`).sort());
  return { added, removed, changed, documentsChanged: !!prev && docKey(prev) !== docKey(cur), factCatalogChanged: !!prev && prev.fact_catalog !== cur.fact_catalog };
}

/** The diff in plain words ("first revision"; "+3 rules, 2 changed, 1 removed"; "no rule changes"). */
export function diffWords(d: RevisionDiff | null): string {
  if (!d) return 'First revision.';
  const parts = [d.added.length && `${d.added.length} added`, d.changed.length && `${d.changed.length} changed`, d.removed.length && `${d.removed.length} removed`].filter(Boolean) as string[];
  const extra = [d.documentsChanged && 'documents changed', d.factCatalogChanged && 'fact catalog changed'].filter(Boolean) as string[];
  const rules = parts.length ? `Rules: ${parts.join(', ')}.` : 'No rule changes.';
  return extra.length ? `${rules} Also: ${extra.join(', ')}.` : rules;
}
