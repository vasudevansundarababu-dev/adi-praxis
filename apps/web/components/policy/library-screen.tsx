'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, FileUpload, LongTextBox, Message, SidePanel, StatusPill, Table, TextBox, type Row } from '@praxis/screen-parts';
import { refuseMessageText } from '@praxis/screen-parts';
import { mutate } from '@/lib/client-api';
import { readRuleChange, ruleChangeReply, type RuleChangeFile } from './rule-change-logic';

/**
 * 20 Dec 2026: the library screen. Import (Admin): the library file, its requirements file and its fact catalog, as
 * JSON; every rule arrives as a draft. Approve (Admin): selected rules, with the same checks as a review. Exclude with a
 * reason. Publish (Admin): the next revision, which a project's Setup and export carry. Standard widgets only.
 * Publish a rule change (Admin, decision #113): a new version of rules the library already publishes, from the Rule
 * notebook's file, published once and pushed to the RL Gym; no task, approval or export step.
 */
type Predicate = Record<string, unknown> | null;
type LibraryRuleRow = {
  id: string; versionId: string; ruleKey: string; title: string; text: string; version: number; versions: number; state: string; drafts: number; contentHash: string;
  draftVersions?: { versionId: string; version: number; contentHash: string; importId: string | null }[];
  kind: string | null; process: string | null; condition: Predicate;
  /** D31: a judged-only rule has no met; its judged part carries the test. */
  requirementCheck: { kind: string; met?: Predicate; when?: Predicate; judged?: string; critical?: true } | null;
  /** TASK-NB Phase E (D22): the owner's marks on the rule. */
  marks?: ('universal' | 'guidance')[];
  source: { document: string; quote: string; locator: string | null } | null;
};
/** A server error in words the Message widget accepts: never a bare code or "Something went wrong". */
const plain = (e: string) => (refuseMessageText(e) ? `The server could not finish this (${e.trim() || 'no detail'}). Nothing was changed; try again.` : e);

export type LibraryView = {
  rules: LibraryRuleRow[];
  counts: { rules: number; approved: number; draft: number; excluded: number; graded: number; critical?: number };
  imports: { id: string; libraryId: string; schemaVersion: string; rules: number; versions: number; requirements: number; documents: number; report: { notes?: string[]; warnings?: string[]; draftRevision?: { author: string | null; madeAt: string | null } }; at: string }[];
  latestExport: { revision: number; exportId: string; sha256: string; rules: number; at: string } | null;
  /** 20 Dec 2026: the library's current fact maps (one per set of case kinds), and whether the latest revision carries each. */
  factMaps?: { version: number; sha256: string; facts: number; notMapped: number; caseKinds: string[]; model: string | null; at: string; published: boolean }[];
  /** Each project whose Setup names this library: its template's case kinds and the map its export takes (or why none). */
  factMapUses?: { projectId: string; projectName: string; template: string | null; caseKinds: string[]; mapVersion: number | null; notice: string | null }[];
  /** TASK-NB Phase E (D22): the owner's marks the library holds (from the latest import that carried them). */
  marks?: { universal: number; guidance: number; sources: { form: string; by: string | null; on: string | null; words: string | null }[] } | null;
};

/** The owner's marks on a rule, in words. */
export function marksWords(marks: ('universal' | 'guidance')[] | undefined): string {
  const words = { universal: 'Universal (applies to every case in scope)', guidance: 'Guidance (not graded)' };
  return (marks ?? []).map((m) => words[m]).join(' · ');
}

/** When a graded rule is met, in words; a judged-only rule (D31) says so. */
export function metWords(check: LibraryRuleRow['requirementCheck']): string {
  if (!check) return 'not graded';
  if (!check.met) return `judged only: ${check.judged ?? ''}`;
  return said(check.met);
}

/** What Publish did, in words: the revision, and how many warnings (each listed under it). */
export function publishedWords(revision: number, unchanged: boolean, warnings: number, markWarnings = 0): string {
  const head = unchanged ? `Nothing changed: revision ${revision} is still the published one.` : `Published revision ${revision}.`;
  const gaps = warnings ? ` ${warnings} warning${warnings === 1 ? '' : 's'}: a value the fact catalog doesn't list, in a version a later approved version supersedes. Those versions ship as they were approved; the latest version of each rule is checked in full.` : '';
  const marks = markWarnings ? ` ${markWarnings} warning${markWarnings === 1 ? '' : 's'} about the owner's rule marks, listed below.` : '';
  return `${head}${gaps}${marks}`;
}

/** The fact maps in words for the library screen: each map's case kinds, hash and fact count, and what each project gets. */
export function factMapWords(view: Pick<LibraryView, 'factMaps' | 'factMapUses' | 'latestExport'>): { title: string; maps: string[][]; uses: string[]; waiting: boolean } {
  const maps = view.factMaps ?? [];
  const uses = (view.factMapUses ?? []).map((u) => `${u.projectName}${u.template ? ` (${u.template})` : ''}: ${u.mapVersion !== null
    ? `the export takes fact map version ${u.mapVersion}, which serves its case kinds ${u.caseKinds.join(', ')}.` : u.notice ?? 'no published revision yet.'}`);
  if (!maps.length) return { title: 'No fact map yet. The RL Gym needs one to read each fact from the case; import one per set of case kinds, with the library or on its own.', maps: [], uses, waiting: false };
  return {
    title: `${maps.length} fact map${maps.length === 1 ? '' : 's'}, one per set of case kinds. A project's export takes the one serving its template's case kinds.`,
    maps: maps.map((m) => [
      `Version ${m.version} · case kinds ${m.caseKinds.join(', ')} · ${m.facts} facts mapped${m.notMapped ? `, ${m.notMapped} listed as not mapped` : ''}${m.model ? ` · case model ${m.model}` : ''}`,
      `SHA-256 ${m.sha256}`,
      m.published ? `Published with revision ${view.latestExport!.revision}.` : 'Not published yet: publish the library, and the next revision carries it.',
    ]),
    uses, waiting: maps.some((m) => !m.published),
  };
}

/** A predicate in plain words: "proof of address age days ≤ 60 AND …". */
export function said(p: Predicate): string {
  if (!p) return 'always (within its process)';
  if (Array.isArray(p.all)) return (p.all as Predicate[]).map(said).join(' AND ');
  if (Array.isArray(p.any)) return `(${(p.any as Predicate[]).map(said).join(' OR ')})`;
  if (p.not) return `NOT ${said(p.not as Predicate)}`;
  const ops: Record<string, string> = { eq: '=', ne: '≠', in: 'is one of', not_in: 'is not one of', lt: '<', lte: '≤', gt: '>', gte: '≥', between: 'between', present: 'is given', absent: 'is not given' };
  const v = p.value === undefined ? '' : ` ${Array.isArray(p.value) ? (p.value as unknown[]).join(', ') : String(p.value)}`;
  return `${String(p.fact).replace(/_/g, ' ')} ${ops[String(p.op)] ?? String(p.op)}${v}`;
}

const KIND_WORDS: Record<string, string> = { case: 'Case requirement', record: 'Step record', action: 'Expected action' };

export function LibraryScreen({ projectId, view, isAdmin }: { projectId: string; view: LibraryView | null; isAdmin: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [files, setFiles] = useState<{ library?: File; requirements?: File; factCatalog?: File; factMap?: File; ruleMarks?: File }>({});
  const [mapOnly, setMapOnly] = useState(false);
  const [reading, setReading] = useState<LibraryRuleRow | null>(null);
  const [excluding, setExcluding] = useState<LibraryRuleRow | null>(null);
  const [reason, setReason] = useState('');
  const [filter, setFilter] = useState('');
  const [changing, setChanging] = useState(false);
  const [change, setChange] = useState<{ name: string; bytes: number; file: RuleChangeFile | null; refused: string | null } | null>(null);

  const drafts = useMemo(() => (view?.rules ?? []).filter((r) => r.drafts > 0 && r.state !== 'EXCLUDED'), [view]);
  if (!view) return <Message kind="error" title="The library could not be loaded. Reload this page to try again." />;

  const run = async (f: () => Promise<{ ok: boolean; error: string | null; problems?: string[] }>, done: string | ((r: unknown) => string)) => {
    setPending(true); setError(null); setProblems([]); setNote(null);
    const r = await f();
    setPending(false);
    if (!r.ok) { setError(r.error); setProblems(r.problems ?? []); return false; }
    setNote(typeof done === 'string' ? done : done(r)); router.refresh();
    return true;
  };
  async function importFiles() {
    if (!files.library) return;
    const read = async (f?: File) => (f ? JSON.parse(await f.text()) as unknown : undefined);
    let body: Record<string, unknown>;
    try { body = { library: await read(files.library), requirements: await read(files.requirements) ?? null, factCatalog: await read(files.factCatalog) ?? null, factMap: await read(files.factMap) ?? null, ruleMarks: await read(files.ruleMarks) ?? null }; } catch {
      setError('One of the files is not JSON.'); return;
    }
    let said = 'Imported.';
    const ok = await run(async () => {
      const r = await mutate<{ rules: number; versions: number; requirements: number; report: { warnings: string[] } }>('POST', `/projects/${projectId}/policy/library-imports`, body);
      if (r.ok && r.data) said = `Imported ${r.data.rules} rules (${r.data.versions} versions, ${r.data.requirements} with a requirement). Every one is a draft until you approve it.${r.data.report.warnings.length ? ` ${r.data.report.warnings.length} warning${r.data.report.warnings.length === 1 ? '' : 's'}: see the import notes.` : ''}`;
      return r;
    }, () => said);
    if (ok) { setImporting(false); setFiles({}); }
  }
  async function importMap() {
    if (!files.factMap) return;
    let factMap: unknown;
    try { factMap = JSON.parse(await files.factMap.text()); } catch { setError('The fact map is not JSON.'); return; }
    let said = 'Fact map imported. Publish the library for the next revision to carry it.';
    let warned: string[] = [];
    const ok = await run(async () => {
      // A v3 file answers with one stored map per model pack, its notes and its warnings.
      const r = await mutate<{ maps?: { pack: string; version: number; unchanged: boolean }[]; notes?: string[]; warnings?: string[] }>('POST', `/projects/${projectId}/policy/library/fact-maps`, { factMap });
      if (r.ok && r.data?.maps) {
        warned = [...(r.data.notes ?? []), ...(r.data.warnings ?? [])];
        said = `Fact map v3 imported as ${r.data.maps.map((m) => `version ${m.version} for ${m.pack}${m.unchanged ? ' (unchanged)' : ''}`).join(', ')}. The earlier versions are kept. Publish the library for the next revision to carry ${r.data.maps.length === 1 ? 'it' : 'them'}.`;
      }
      return r;
    }, () => said);
    if (ok) { setMapOnly(false); setFiles({}); setProblems(warned); }
  }
  const map = factMapWords(view);
  // Owner, 20 Dec 2026: a superseded version's value gap doesn't stop the publication; it is listed under the result.
  async function publish() {
    let said = 'Published.';
    let warned: string[] = [];
    const ok = await run(async () => {
      const r = await mutate<{ revision: number; unchanged: boolean; warnings?: string[] }>('POST', `/projects/${projectId}/policy/library/publications`, {});
      if (r.ok && r.data) {
        warned = r.data.warnings ?? [];
        const gaps = warned.filter((w) => /\(superseded by version \d+\)$/.test(w)).length;
        said = publishedWords(r.data.revision, r.data.unchanged, gaps, warned.length - gaps);
      }
      return r;
    }, () => said);
    if (ok) setProblems(warned);
  }
  async function chooseChange(f: File) {
    const read = readRuleChange(await f.text());
    setChange({ name: f.name, bytes: f.size, file: read.ok ? read.file : null, refused: read.ok ? null : read.reason });
  }
  // Sent exactly as the notebook wrote it, under this console's own signed-in session (no token), keyed by its SHA-256.
  async function publishChange() {
    const file = change?.file;
    if (!file) return;
    setPending(true); setError(null); setProblems([]); setNote(null);
    let status = 0, body: unknown = null;
    try {
      const res = await fetch(`/api/v1/projects/${projectId}/policy/rule-corrections`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': file.sha256 }, body: file.text,
      });
      status = res.status; body = await res.json().catch(() => null);
    } catch { /* status 0: said below */ }
    setPending(false);
    const said = status ? ruleChangeReply(status, body) : { ok: false, words: 'Could not reach the server. Nothing was sent; try again.', lines: [] };
    if (!said.ok) { setError(said.words); return; }
    setNote(said.words); setProblems(said.lines); setChanging(false); setChange(null); router.refresh();
  }
  async function approve(ids: string[]) {
    let approved = 0;
    const refused: string[] = [];
    setPending(true); setError(null); setProblems([]); setNote(null);
    // The exact draft versions shown here, each with the hash of what was shown, sent per import that made them.
    const batches: { importId: string; versions: { versionId: string; version: number; contentHash: string }[] }[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const byImport = new Map<string, { versionId: string; version: number; contentHash: string }[]>();
      for (const [ruleKey, d] of ids.slice(i, i + 100).flatMap((id) => (byId.get(id)?.draftVersions ?? []).map((x) => [byId.get(id)!.ruleKey, x] as const))) {
        if (!d.importId) { refused.push(`${ruleKey} version ${d.version}: not from an import, so it is approved on the rule's own page.`); continue; }
        byImport.set(d.importId, [...(byImport.get(d.importId) ?? []), { versionId: d.versionId, version: d.version, contentHash: d.contentHash }]);
      }
      for (const [importId, versions] of byImport) batches.push({ importId, versions });
    }
    for (const batch of batches) {
      const r = await mutate<{ approved: string[]; refused: { ruleKey: string; reasons: string[] }[] }>('POST', `/projects/${projectId}/policy/library/approvals`, batch);
      if (!r.ok || !r.data) { setPending(false); setError(r.error); return; }
      approved += r.data.approved.length;
      refused.push(...r.data.refused.map((x) => `${x.ruleKey}: ${x.reasons.join(' ')}`));
    }
    setPending(false);
    setNote(`${approved} approved${refused.length ? `; ${refused.length} not approved (see below)` : ''}.`);
    setProblems(refused);
    router.refresh();
  }
  async function exclude() {
    if (!excluding || !reason.trim()) return;
    // An approved rule is first set back to a draft (its approved version never changes), then the draft is excluded.
    if (excluding.state === 'REVIEWED') {
      const back = await mutate<{ versionId: string; contentHash: string }>('PUT', `/projects/${projectId}/policy/rules/${excluding.id}/applied`, { applied: false, expectedContentHash: excluding.contentHash });
      if (!back.ok || !back.data) { setError(back.error); return; }
      await run(() => mutate('POST', `/projects/${projectId}/policy/rule-versions/${back.data!.versionId}/exclude`, { expectedContentHash: back.data!.contentHash, reason }), `${excluding.ruleKey} excluded.`);
    } else {
      await run(() => mutate('POST', `/projects/${projectId}/policy/rule-versions/${excluding.versionId}/exclude`, { expectedContentHash: excluding.contentHash, reason }), `${excluding.ruleKey} excluded.`);
    }
    setExcluding(null); setReason('');
  }

  const rows: Row[] = view.rules.filter((r) => !filter || r.state === filter).map((r) => ({
    id: r.id,
    values: { rule: r.ruleKey, title: r.title, state: r.state === 'REVIEWED' ? 'Approved' : r.state === 'DRAFT' ? 'Draft' : r.state === 'EXCLUDED' ? 'Excluded' : r.state,
      graded: r.requirementCheck ? `${KIND_WORDS[r.requirementCheck.kind] ?? r.requirementCheck.kind}${r.requirementCheck.met ? '' : ' · judged only'}${r.requirementCheck.critical ? ' · critical' : ''}` : 'Not graded', version: r.version, process: (r.process ?? '').replace(/_/g, ' '),
      marks: marksWords(r.marks) },
  }));
  const byId = new Map(view.rules.map((r) => [r.id, r]));
  const last = view.imports[0];

  return <section className="grid gap-4" data-screen="rule-library">
    <div className="flex flex-wrap gap-2">
      <StatusPill look="neutral">{view.counts.rules} rules</StatusPill>
      <StatusPill look="good">{view.counts.approved} approved</StatusPill>
      <StatusPill look={view.counts.draft ? 'attention' : 'neutral'}>{view.counts.draft} draft</StatusPill>
      <StatusPill look="neutral">{view.counts.excluded} excluded</StatusPill>
      <StatusPill look="neutral">{view.counts.graded} graded (with a requirement)</StatusPill>
      <StatusPill look="neutral">{view.counts.critical ?? 0} critical</StatusPill>
      {view.marks && <StatusPill look="neutral">Owner&apos;s marks: {view.marks.universal} universal, {view.marks.guidance} guidance</StatusPill>}
      {view.latestExport ? <StatusPill look="good">Published revision {view.latestExport.revision}</StatusPill> : <StatusPill look="attention">Not published</StatusPill>}
    </div>
    {error && <Message kind="error" title={plain(error)}>{problems.length > 0 && <ul>{problems.slice(0, 10).map((p) => <li key={p}>{p}</li>)}</ul>}</Message>}
    {note && <Message kind="information" title={note}>{!error && problems.length > 0 && <ul>{problems.slice(0, 20).map((p) => <li key={p}>{p}</li>)}</ul>}</Message>}
    {isAdmin && <div className="flex flex-wrap gap-2">
      <Button onClick={() => setImporting(true)}>Import a library file</Button>
      <Button look="main" disabled={pending || !drafts.length} onClick={() => approve(drafts.map((r) => r.id))}>Approve all {drafts.length} draft rules</Button>
      <Button onClick={() => setMapOnly(true)}>Import a fact map</Button>
      <Button disabled={pending || !view.counts.approved} onClick={publish}>Publish the library</Button>
      <Button disabled={pending || !view.latestExport} onClick={() => setChanging(true)}>Publish a rule change</Button>
    </div>}
    <div data-fact-map><Message kind={map.waiting || (view.factMapUses ?? []).some((u) => u.notice) ? 'warning' : 'information'} title={map.title}>
      {map.maps.map((lines) => <ul key={lines[1]} data-fact-map-version>{lines.map((l) => <li key={l} className={l.startsWith('SHA-256') ? 'font-mono break-all' : undefined}>{l}</li>)}</ul>)}
      {map.uses.length > 0 && <><p className="font-semibold">Projects that name this library</p><ul data-fact-map-uses>{map.uses.map((u) => <li key={u}>{u}</li>)}</ul></>}
    </Message></div>
    {!isAdmin && <Message kind="information" title="The Admin imports, approves and publishes the library. You can read it here." />}
    {last && <details className="rounded-lg border border-line p-3 text-sm"><summary>Last import: {last.libraryId} · {last.schemaVersion} · {last.rules} rules · {new Date(last.at).toLocaleString()}</summary>
      <ul>{[...(last.report.notes ?? [])].map((n) => <li key={n.slice(0, 80)}>{n.length > 600 ? `${n.slice(0, 600)}…` : n}</li>)}</ul>
    </details>}
    <div className="flex flex-wrap gap-2 text-sm">
      Show: {[['', 'All'], ['DRAFT', 'Draft'], ['REVIEWED', 'Approved'], ['EXCLUDED', 'Excluded']].map(([v, l]) => <Button key={v} look={filter === v ? 'main' : 'plain'} onClick={() => setFilter(v!)}>{l}</Button>)}
    </div>
    <Table title="Rules" emptyText="No rules yet. The Admin imports a library file." columns={[
      { id: 'rule', label: 'Rule', searchable: true, sortable: true }, { id: 'title', label: 'Title', searchable: true },
      { id: 'state', label: 'State', sortable: true }, { id: 'graded', label: 'Graded as', sortable: true }, { id: 'marks', label: 'Owner\'s mark', sortable: true }, { id: 'process', label: 'Process', sortable: true }, { id: 'version', label: 'Version', number: true },
    ]} rows={rows}
      draw={(row, col) => col.id === 'state' ? <StatusPill look={row.values.state === 'Approved' ? 'good' : row.values.state === 'Draft' ? 'attention' : 'neutral'}>{row.values.state}</StatusPill> : undefined}
      rowActions={[
        { label: 'Read', onAction: (row) => setReading(byId.get(row.id) ?? null) },
        ...(isAdmin ? [
          { label: 'Approve', onAction: (row: Row) => { const r = byId.get(row.id); if (r?.drafts) void approve([r.id]); } },
          { label: 'Exclude', onAction: (row: Row) => { const r = byId.get(row.id); if (r && r.state !== 'EXCLUDED') setExcluding(r); } },
        ] : []),
      ]} />
    {reading && <SidePanel title={reading.title} onClose={() => setReading(null)}>
      <div className="grid gap-2 text-sm">
        <p className="font-mono">{reading.ruleKey} · version {reading.version} · {reading.state === 'REVIEWED' ? 'Approved' : reading.state === 'DRAFT' ? 'Draft' : reading.state}</p>
        <p>{reading.text}</p>
        {reading.source && <blockquote className="border-l-4 border-line pl-3">“{reading.source.quote || 'No words from the document: backed by the expert.'}” · {reading.source.document}{reading.source.locator ? `, ${reading.source.locator}` : ''}</blockquote>}
        <p><strong>Applies when:</strong> {said(reading.condition)}{reading.requirementCheck?.when ? ` AND ${said(reading.requirementCheck.when)}` : ''}</p>
        <p><strong>Met when:</strong> {metWords(reading.requirementCheck)}</p>
        {(reading.marks ?? []).length > 0 && <p data-marks><strong>Owner&apos;s mark:</strong> {marksWords(reading.marks)}</p>}
        {reading.requirementCheck && <p><strong>Read from:</strong> {KIND_WORDS[reading.requirementCheck.kind]}{reading.requirementCheck.judged ? ` · judged part: ${reading.requirementCheck.judged}` : ''}</p>}
        {reading.requirementCheck?.critical && <p data-critical><strong>Critical:</strong> failing this requirement is a critical failure.</p>}
      </div>
    </SidePanel>}
    {excluding && <SidePanel title={`Exclude ${excluding.ruleKey}`} onClose={() => setExcluding(null)}>
      <LongTextBox id="exclude-reason" label="Why it is excluded" required value={reason} onChange={setReason} limit={1000} />
      <Button look="main" disabled={!reason.trim() || pending} onClick={exclude}>Exclude</Button>
    </SidePanel>}
    {importing && <SidePanel title="Import a library file" onClose={() => setImporting(false)}>
      <p className="text-sm">The policy library (v1 to v1.4, or a draft revision that carries one), and, for v1 to v1.3, its requirements file. Add the fact catalog it is written over when the project has none, and the owner&apos;s rule marks (universal, guidance) when there are any. Every rule arrives as a draft; nothing is approved by the import.</p>
      {(['library', 'requirements', 'factCatalog', 'factMap', 'ruleMarks'] as const).map((k) => <FileUpload key={k} id={`import-${k}`} label={k === 'library' ? 'Policy library or draft revision (JSON)' : k === 'requirements' ? 'Requirements (JSON, optional)' : k === 'factCatalog' ? 'Fact catalog (JSON, optional)' : k === 'factMap' ? 'Fact map (JSON, optional)' : 'Owner\'s rule marks (JSON, optional)'}
        kinds={[{ name: 'JSON', endings: ['.json'] }]} maxBytes={20 * 1024 * 1024} value={files[k] ? { name: files[k]!.name, bytes: files[k]!.size } : null}
        onChoose={(f) => setFiles((x) => ({ ...x, [k]: f }))} onRemove={() => setFiles((x) => ({ ...x, [k]: undefined }))} />)}
      <TextBox id="import-note" label="What happens" readOnly value="Checked whole: a rule that does not check refuses the import, and nothing is written." onChange={() => undefined} />
      <Button look="main" disabled={!files.library || pending} onClick={importFiles}>Import</Button>
    </SidePanel>}
    {changing && <SidePanel title="Publish a rule change" onClose={() => { setChanging(false); setChange(null); }}>
      <p className="text-sm">A new version of rules this library already publishes: any value, condition, threshold, wording or effective date. Choose the rule change file the Rule notebook wrote, check what it changes, and press Publish. It is published once, under your name, and sent to the RL Gym, which compiles and runs each rule, recomputes the answer key and makes a new suite version. No task, approval or export changes. A new rule goes through the task instead.</p>
      <FileUpload id="rule-change-file" label="Rule change file from the Rule notebook (JSON)" kinds={[{ name: 'JSON', endings: ['.json'] }]} maxBytes={20 * 1024 * 1024}
        value={change ? { name: change.name, bytes: change.bytes } : null}
        onChoose={(f) => { void chooseChange(f); }} onRemove={() => setChange(null)} />
      {change?.refused && <Message kind="error" title={change.refused} />}
      {change?.file && <Table title={`${change.file.lines.length} rule${change.file.lines.length === 1 ? '' : 's'} in this change`} emptyText="No rule." columns={[
        { id: 'rule', label: 'Rule', searchable: true }, { id: 'versions', label: 'Version' }, { id: 'kind', label: 'How it changes' },
        { id: 'from', label: 'In force from' }, { id: 'results', label: 'Bank results that change', number: true },
      ]} rows={change.file.lines.map((l) => ({ id: l.rule, values: { rule: l.rule, versions: `${l.from} → ${l.to}`, kind: `${l.kind}${l.summary ? `: ${l.summary}` : ''}`, from: l.effectiveFrom ?? 'its document\'s date', results: l.resultsChange } }))} />}
      {change?.file && <TextBox id="rule-change-sha" label="File SHA-256" readOnly value={change.file.sha256} onChange={() => undefined} />}
      <Button look="main" disabled={!change?.file || pending} onClick={publishChange}>Publish</Button>
    </SidePanel>}
    {mapOnly && <SidePanel title="Import a fact map" onClose={() => setMapOnly(false)}>
      <p className="text-sm">Where each fact of the catalog is read from, in the format Studio and the RL Gym share, with the template case kinds it serves (<code>case_kinds</code>). It is checked against the fact catalog. A map for the same case kinds replaces the current one; earlier versions are kept. A fact map v3 file is made into one map per case model, for the case kinds of the current map on that model. The library&apos;s next published revision carries it, even when no rule changed.</p>
      <FileUpload id="import-fact-map" label="Fact map (JSON)" kinds={[{ name: 'JSON', endings: ['.json'] }]} maxBytes={20 * 1024 * 1024}
        value={files.factMap ? { name: files.factMap.name, bytes: files.factMap.size } : null}
        onChoose={(f) => setFiles((x) => ({ ...x, factMap: f }))} onRemove={() => setFiles((x) => ({ ...x, factMap: undefined }))} />
      <Button look="main" disabled={!files.factMap || pending} onClick={importMap}>Import</Button>
    </SidePanel>}
  </section>;
}
