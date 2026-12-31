'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Button, FileUpload, JudgementControl, LongTextBox, Message, MultiChoice, PickList, ReadinessCard, SidePanel, StatusPill,
  Tabs, TextBox, YesNo, isJudged, type Judgement, type TabItem,
} from '@praxis/screen-parts';
import { refuseMessageText } from '@praxis/screen-parts';
import { mutate, upload as uploadFile } from '@/lib/client-api';

/**
 * 20 Dec 2026: the new Project Setup (the agreed Setup mockup), done by the PM or Admin as the senior SME. Six
 * tabs: Bank documents, Rule library, Steps, Routing and people, Accepted documents, Review and confirm. What it asks
 * comes from the published template (its steps and goals, case kinds, and its setup needs as labels); the bank supplies
 * its own. Setup associates no rules: the SME does that in each task. Only standard widgets (principle 17).
 */
type Section = { number?: string; heading?: string; text: string };
type BriefDocument = { id: string; name: string; kind: string; note: string; sections: Section[]; source?: Record<string, unknown> };
type NamedValue = { name: string; value: string; unit: string; source: string };
const RULE_RESULTS = [
  { value: 'satisfied', label: 'Satisfied' },
  { value: 'not_satisfied', label: 'Not satisfied' },
  { value: 'missing_information', label: 'Missing information' },
  { value: 'not_applicable', label: 'Not applicable' },
] as const;
type FindingRule = { status: (typeof RULE_RESULTS)[number]['value']; scope: 'step' | 'case'; value: string };
type FindingMapping = { rules: FindingRule[]; otherwise: string };
type StepBrief = { sop: { document: string; section: string }[]; notInSop: boolean; meaning: string; findingValues: string[]; findingMapping?: FindingMapping; values: NamedValue[] };
type Queue = { name: string; usedFor: string; acknowledgement: string; source: string };
type Role = { role: string; who: string; mayDecide: string; source: string };
type Accepted = { caseKind: string; document: string; accepted: string; source: string };
/** A server error in words the Message widget accepts: never a bare code or "Something went wrong". */
const plain = (e: string) => (refuseMessageText(e) ? `The server could not finish this (${e.trim() || 'no detail'}). Nothing was changed; try again.` : e);

export type BriefContent = {
  documents: BriefDocument[];
  library: { projectId: string; libraryId: string } | null;
  steps: Record<string, StepBrief>;
  routing: { queues: Queue[]; roles: Role[]; timeZone: string };
  accepted: Accepted[];
};
type Library = { projectId: string; projectName: string; libraryId: string; rules: number; approved: number; draft: number; excluded: number; revision: number | null };
type Item = { id: string; target: string; step?: string; label: string; value: unknown; source: { document: string; section: string; quote: string } };
export type SetupBriefView = {
  model: 'setup-brief';
  shape: {
    template: { key: string; version: number };
    steps: { name: string; goal: string; goalKey?: string; labels: string[]; outcome?: boolean }[];
    caseKinds: { name: string; label?: string; documents: string[]; labels: string[] }[];
    documentLabels: string[]; routingLabels: string[]; needsQueues: boolean; needsRoles: boolean; decisions: string[]; reviews: string[];
  };
  revision: number;
  content: BriefContent;
  confirmed: { by: string; at: string; revision: number } | null;
  checks: { ok: boolean; text: string; tab: string }[];
  libraries: Library[];
  documentKinds: { value: string; label: string }[];
  proposal: { id: string; model: string; items: Item[]; notes: string | null; at: string } | null;
  reopened?: { reason: string; by: string; at: string; sendBacks: string[]; fromRevision: number; lastConfirmedRevision: number } | null;
  sendBacks?: SendBack[];
};
export type SendBack = { id: string; sendBackId: string; requestedBy: string; role: string; reason: string; items: { stepKey: string; stepName: string | null; part: string; note: string | null }[]; status: string; addressedRevision: number | null; at: string };
const ROLE_WORDS: Record<string, string> = { rl_admin: 'RL Admin', rl_engineer: 'RL Engineer' };
const PART_WORDS: Record<string, string> = { meaning: 'meaning', finding_values: 'finding values', values: 'named values', sop: 'SOP citation', library: 'rule library' };

const TABS = [
  ['documents', 'Bank documents', 'Upload the bank’s own documents and say what kind each is. Each step cites the SOP.'],
  ['library', 'Rule library', 'Name the one rule library this project uses. Setup associates no rules; the SME does that in each task.'],
  ['steps', 'Steps', 'For each step: cite the SOP (or say it does not cover the step), the finding values, and the bank’s named values.'],
  ['routing', 'Routing and people', 'Where cases go and how fast they are acknowledged, who does what, and the bank’s time zone.'],
  ['accepted', 'Accepted documents', 'What the bank accepts for each document a case kind requires, with its source.'],
  ['confirm', 'Review and confirm', 'Check everything, then confirm. Confirming makes this Setup the one tasks are assigned against.'],
] as const;
type Tab = (typeof TABS)[number][0];

const sectionLabel = (s: Section) => [s.number, s.heading].filter(Boolean).join(' ') || s.text.trim().slice(0, 60);
const emptyStep = (): StepBrief => ({ sop: [], notInSop: false, meaning: '', findingValues: [], values: [] });
const newId = () => `doc-${crypto.randomUUID().slice(0, 8)}`;
const zones = (): string[] => {
  try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf('timeZone'); } catch { return ['UTC']; }
};

/** Puts the values the person kept from a proposal into the Setup (unsaved until they press Save). */
export function applyKept(content: BriefContent, kept: Item[]): BriefContent {
  const next: BriefContent = structuredClone(content);
  for (const k of kept) {
    if (k.step) next.steps[k.step] ??= emptyStep();
    const step = k.step ? next.steps[k.step]! : null;
    if (k.target === 'step.sop' && step && !step.sop.some((c) => c.section === k.value)) { step.sop.push({ document: k.source.document, section: String(k.value) }); step.notInSop = false; }
    if (k.target === 'step.findingValues' && step && Array.isArray(k.value)) step.findingValues = [...new Set([...step.findingValues, ...(k.value as string[])])];
    if (k.target === 'step.values' && step) step.values.push(k.value as NamedValue);
    if (k.target === 'step.meaning' && step) step.meaning = String(k.value);
    if (k.target === 'routing.queues') next.routing.queues.push(k.value as Queue);
    if (k.target === 'routing.roles') next.routing.roles.push(k.value as Role);
    if (k.target === 'routing.timeZone') next.routing.timeZone = String(k.value);
  }
  return next;
}

/** Rows the person added and left empty are not saved (an empty finding value or named value means nothing). */
export function withoutEmptyRows(content: BriefContent): BriefContent {
  const out: BriefContent = structuredClone(content);
  for (const s of Object.values(out.steps)) {
    s.findingValues = s.findingValues.map((v) => v.trim()).filter(Boolean);
    s.values = s.values.filter((v) => v.name.trim() && v.value.trim());
  }
  out.routing.queues = out.routing.queues.filter((q) => q.name.trim());
  out.routing.roles = out.routing.roles.filter((r) => r.role.trim());
  out.accepted = out.accepted.filter((a) => a.accepted.trim() || a.source.trim());
  return out;
}

/** A proposal's value, changed by the person: the words they typed, in the shape the target needs. */
function changed(item: Item, words: string): unknown {
  if (item.target === 'step.findingValues') return words.split('·').map((w) => w.trim()).filter(Boolean);
  if (item.target === 'step.values') return { ...(item.value as NamedValue), value: words };
  if (item.target === 'routing.queues') return { ...(item.value as Queue), name: words };
  if (item.target === 'routing.roles') return { ...(item.value as Role), role: words };
  return words;
}

export function V4SetupBrief({ id, view, isAdmin }: { id: string; view: SetupBriefView; isAdmin: boolean }) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('documents');
  const [content, setContent] = useState<BriefContent>(view.content);
  const [revision, setRevision] = useState(view.revision);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [step, setStep] = useState(view.shape.steps[0]?.name ?? '');
  const [uploading, setUploading] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [citing, setCiting] = useState(false);
  const [proposal, setProposal] = useState(view.proposal);
  const [judgements, setJudgements] = useState<Record<string, Judgement & { words?: string }>>({});
  const [note, setNote] = useState<string | null>(null);
  const [reopening, setReopening] = useState(false);
  const [reopenReason, setReopenReason] = useState('');
  const openBacks = (view.sendBacks ?? []).filter((b) => b.status === 'OPEN');
  const [answering, setAnswering] = useState<string[]>(openBacks.map((b) => b.id));

  const change = (f: (c: BriefContent) => BriefContent) => { setContent((c) => f(structuredClone(c))); setDirty(true); };
  const stepOf = (name: string) => content.steps[name] ?? emptyStep();
  const setStepBrief = (name: string, f: (s: StepBrief) => void) => change((c) => { c.steps[name] ??= emptyStep(); f(c.steps[name]!); return c; });
  const sops = content.documents.filter((d) => d.kind === 'sop');
  const library = view.libraries.find((l) => l.projectId === content.library?.projectId) ?? null;
  const allJudged = proposal ? proposal.items.every((i) => {
    const j = judgements[i.id];
    return j && isJudged(j, { replacementGiven: Boolean(j.words?.trim()) });
  }) : false;

  const failing = view.checks.filter((c) => !c.ok);
  const tabs: TabItem[] = TABS.map(([tid, label]) => ({
    id: tid, label,
    // A tab the template asks nothing of (no case kind requires a document) has nothing to complete.
    mark: tid === 'confirm' ? (view.confirmed && !dirty ? 'complete' : 'untouched')
      : failing.some((c) => c.tab === tid) ? 'errors' : view.checks.some((c) => c.tab === tid) ? 'complete'
        : tid === 'accepted' && !view.shape.caseKinds.some((k) => k.documents.length) ? 'read_only' : 'untouched',
    errorCount: failing.filter((c) => c.tab === tid).length || undefined,
  }));

  async function save() {
    if (pending) return;
    setPending(true); setError(null); setProblems([]);
    const r = await mutate<{ revision: number }>('PUT', `/projects/${id}/setup/brief`, { expectedRevision: revision, content: withoutEmptyRows(content) });
    setPending(false);
    if (!r.ok || !r.data) { setError(r.error); setProblems(r.problems ?? []); return; }
    setRevision(r.data.revision); setDirty(false); router.refresh();
  }
  async function confirm() {
    if (pending || dirty) return;
    setPending(true); setError(null); setProblems([]);
    const r = await mutate<{ revision: number }>('POST', `/projects/${id}/setup/brief/confirm`, { expectedRevision: revision });
    setPending(false);
    if (!r.ok || !r.data) { setError(r.error); setProblems(r.problems ?? []); return; }
    setRevision(r.data.revision); router.refresh();
  }
  async function choose(file: File) {
    setUploading(true); setError(null);
    const form = new FormData();
    form.append('file', file, file.name);
    const r = await uploadFile<{ document: Omit<BriefDocument, 'id' | 'kind' | 'note'> }>(`/projects/${id}/setup/documents`, form);
    setUploading(false);
    if (!r.ok || !r.data) { setError(r.error ?? 'The document could not be read.'); return; }
    const doc = r.data.document;
    change((c) => { c.documents.push({ id: newId(), kind: 'other', note: '', ...doc }); return c; });
    setUploadOpen(false);
  }
  async function reopen() {
    if (pending || !reopenReason.trim()) return;
    setPending(true); setError(null); setProblems([]);
    const r = await mutate<{ revision: number }>('POST', `/projects/${id}/setup/brief/reopen`, { expectedRevision: revision, reason: reopenReason, sendBacks: answering });
    setPending(false);
    if (!r.ok || !r.data) { setError(r.error); return; }
    setReopening(false); router.refresh();
  }
  async function propose() {
    if (dirty) { setError('Save first: the assistant reads the saved documents.'); return; }
    setPending(true); setError(null); setNote(null);
    const r = await mutate<NonNullable<SetupBriefView['proposal']>>('POST', `/projects/${id}/setup/brief/proposals`, {});
    setPending(false);
    if (!r.ok || !r.data) { setError(r.error); return; }
    setProposal(r.data); setJudgements({});
    setNote(`${r.data.items.length} proposals ready on Steps and on Routing and people. Judge each one.`);
  }
  async function keep() {
    if (!proposal || !allJudged) return;
    setPending(true); setError(null);
    const r = await mutate<{ kept: Item[] }>('POST', `/projects/${id}/setup/brief/proposals/${proposal.id}/judgements`, {
      judgements: proposal.items.map((i) => {
        const j = judgements[i.id]!;
        return { itemId: i.id, decision: j.choice, ...(j.choice === 'change' ? { value: changed(i, j.words ?? '') } : {}), ...(j.reason ? { reason: j.reason } : {}) };
      }),
    });
    setPending(false);
    if (!r.ok || !r.data) { setError(r.error); setProblems(r.problems ?? []); return; }
    change((c) => applyKept(c, r.data!.kept));
    setProposal(null);
    setNote(`${r.data.kept.length} kept. Press Save to keep them in the Setup.`);
  }

  const proposalsFor = (pred: (i: Item) => boolean) => (proposal?.items ?? []).filter(pred).map((i) => {
    const j = judgements[i.id] ?? { choice: '', reason: '' };
    const doc = content.documents.find((d) => d.id === i.source.document);
    return <JudgementControl key={i.id} id={`proposal-${i.id}`} what={i.label} proposed value={<span>{i.label}</span>}
      source={`${doc?.name ?? 'Document'}, ${i.source.section}: “${i.source.quote}”`}
      judgement={j} onJudge={(n) => setJudgements((all) => ({ ...all, [i.id]: { ...all[i.id], ...n } }))}
      replacementGiven={Boolean(j.words?.trim())}
      changeField={<TextBox id={`proposal-${i.id}-change`} label="Changed value" help={i.target === 'step.findingValues' ? 'Separate values with ·' : undefined}
        value={j.words ?? ''} onChange={(w) => setJudgements((all) => ({ ...all, [i.id]: { ...(all[i.id] ?? { choice: 'change', reason: '' }), words: w } }))} />} />;
  });

  const rows = <T extends object>(list: T[], fields: [keyof T, string][], onEdit: (i: number, k: keyof T, v: string) => void, onRemove: (i: number) => void, name: string) =>
    <div className="grid gap-3">
      {list.map((row, i) => <div key={i} className="grid gap-2 rounded-lg border border-line p-3 sm:grid-cols-5">
        {fields.map(([k, label]) => <TextBox key={String(k)} id={`${name}-${i}-${String(k)}`} label={label} value={String(row[k] ?? '')} onChange={(v) => onEdit(i, k, v)} />)}
        <div className="flex items-end"><Button onClick={() => onRemove(i)}>Remove<span className="sr-only"> {name} {i + 1}</span></Button></div>
      </div>)}
      {!list.length && <p className="text-sm text-fg-muted">None yet.</p>}
    </div>;

  const current = view.shape.steps.find((s) => s.name === step);
  const sb = current ? stepOf(current.name) : null;
  const allZones = useMemo(zones, []);

  let body: React.ReactNode = null;
  if (tab === 'documents') {
    body = <section className="grid gap-3">
      {view.shape.documentLabels.length > 0 && <p className="text-sm">The template names: {view.shape.documentLabels.map((l) => <StatusPill key={l} look="neutral">{l}</StatusPill>)}</p>}
      {content.documents.map((d, i) => <div key={d.id} className="grid gap-2 rounded-lg border border-line p-3 sm:grid-cols-3" data-document={d.name}>
        <div><strong>{d.name}</strong><div className="text-sm text-fg-muted">{d.sections.length} sections</div></div>
        <PickList id={`doc-kind-${i}`} label="Kind" choices={view.documentKinds} value={d.kind} onChange={(v) => change((c) => { c.documents[i]!.kind = v; return c; })} />
        <div className="flex items-end"><Button onClick={() => change((c) => { c.documents.splice(i, 1); return c; })}>Remove<span className="sr-only"> {d.name}</span></Button></div>
      </div>)}
      {!content.documents.length && <p className="text-sm text-fg-muted">No documents yet.</p>}
      <div><Button look="main" onClick={() => setUploadOpen(true)}>Upload a document</Button></div>
    </section>;
  } else if (tab === 'library') {
    body = <section className="grid gap-3">
      <PickList id="library" label="Library" help="Rules are added and approved in the library (Admin), never here."
        choices={[{ value: '', label: 'Choose a library' }, ...view.libraries.map((l) => ({ value: l.projectId, label: `${l.libraryId} · ${l.revision ? `revision ${l.revision}` : 'not published'} · ${l.rules} rules` }))]}
        value={content.library?.projectId ?? ''}
        onChange={(v) => change((c) => { const l = view.libraries.find((x) => x.projectId === v); c.library = l ? { projectId: l.projectId, libraryId: l.libraryId } : null; return c; })} />
      {library && <div className="grid gap-2 text-sm">
        <p><StatusPill look="good">{library.approved} approved</StatusPill> <StatusPill look={library.draft ? 'attention' : 'neutral'}>{library.draft} draft</StatusPill> <StatusPill look="neutral">{library.excluded} excluded</StatusPill></p>
        {library.draft > 0 && <Message kind="warning" title="Every rule must be approved in the library before this Setup can be confirmed." />}
        <p><a className="underline" href={`/projects/${library.projectId}/policy/library`}>Open the library</a></p>
      </div>}
      {!view.libraries.length && <Message kind="information" title="No library has been imported yet.">{isAdmin ? <a className="underline" href={`/projects/${id}/policy/library`}>Import a library file</a> : 'An Admin imports the library.'}</Message>}
      {isAdmin && view.libraries.length > 0 && <p className="text-sm"><a className="underline" href={`/projects/${id}/policy/library`}>Import a library into this project</a></p>}
    </section>;
  } else if (tab === 'steps' && current && sb) {
    body = <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
      {/* Review of PR #163 (principle 17): the step chooser is the standard pick list, as on the SME screen. */}
      <div className="grid content-start gap-1">
        <PickList id="setup.step" label="Step" value={step} onChange={setStep}
          choices={view.shape.steps.map((s, n) => {
            const b = stepOf(s.name);
            const ready = Boolean(b.meaning.trim()) && b.findingValues.some((v) => v.trim()) && (b.sop.length > 0 || b.notInSop);
            return { value: s.name, label: `${n + 1}. ${s.name} · ${ready ? 'Ready' : 'To do'} · ${b.sop.length} SOP cites · ${b.values.length} values` };
          })} />
      </div>
      <div className="grid content-start gap-4">
        <section className="rounded-lg border border-line p-3">
          <h3 className="font-semibold">{current.name}</h3>
          <p className="text-sm"><strong>Template&apos;s goal (locked):</strong> {current.goal}{current.goalKey && current.goalKey !== current.goal ? <span className="text-fg-muted"> ({current.goalKey})</span> : null}</p>
          {current.labels.length > 0 && <p className="text-sm">The template names: {current.labels.map((l) => <StatusPill key={l} look="neutral">{l}</StatusPill>)}</p>}
        </section>
        <section className="grid gap-2 rounded-lg border border-line p-3">
          <h3 className="font-semibold">Meaning of this step at the bank</h3>
          <LongTextBox id="meaning" label="Meaning of this step" required help="In your words, as senior SME: what this step must establish at this bank, and its possible findings. Cite the SOP below where it covers the step. The SME sees this as the step’s goal." value={sb.meaning} limit={4000} onChange={(v) => setStepBrief(current.name, (s) => { s.meaning = v; })} />
          {proposalsFor((i) => i.step === current.name && i.target === 'step.meaning')}
        </section>
        <section className="grid gap-2 rounded-lg border border-line p-3">
          <h3 className="font-semibold">How the bank does this step (SOP)</h3>
          {sb.sop.map((c) => {
            const d = content.documents.find((x) => x.id === c.document);
            return <blockquote key={c.section} className="border-l-4 border-line pl-3 text-sm"><strong>{c.section}</strong> · {d?.sections.find((x) => sectionLabel(x) === c.section)?.text.slice(0, 400)}</blockquote>;
          })}
          {proposalsFor((i) => i.step === current.name && i.target === 'step.sop')}
          <YesNo id="not-in-sop" label="The SOP does not cover this step (the meaning and values below come from you, as senior SME)" value={sb.notInSop}
            offReason={sb.sop.length ? 'Remove the SOP citations first.' : undefined} onChange={(v) => setStepBrief(current.name, (s) => { s.notInSop = v; })} />
          <div><Button onClick={() => setCiting(true)} disabled={!sops.length}>Cite SOP sections</Button>{!sops.length && <span className="ml-2 text-sm text-fg-muted">Upload a document of kind Procedure (SOP) first.</span>}</div>
        </section>

        <section className="grid gap-2 rounded-lg border border-line p-3">
          <h3 className="font-semibold">Finding values</h3>
          <p className="text-sm text-fg-muted">What the agent may conclude for this step at this bank.</p>
          {sb.findingValues.map((v, i) => <div key={i} className="flex items-end gap-2">
            <TextBox id={`finding-${i}`} label={`Value ${i + 1}`} value={v} onChange={(w) => setStepBrief(current.name, (s) => { s.findingValues[i] = w; })} />
            <Button onClick={() => setStepBrief(current.name, (s) => { s.findingValues.splice(i, 1); })}>Remove<span className="sr-only"> value {i + 1}</span></Button>
          </div>)}
          {proposalsFor((i) => i.step === current.name && i.target === 'step.findingValues')}
          <div><Button onClick={() => setStepBrief(current.name, (s) => { s.findingValues.push(''); })}>Add a value</Button></div>
          <FindingMappingFields step={sb} outcome={Boolean(current.outcome)}
            onChange={(mapping) => setStepBrief(current.name, (s) => { s.findingMapping = mapping; })} />
        </section>
        <section className="grid gap-2 rounded-lg border border-line p-3">
          <h3 className="font-semibold">Bank’s values for this step</h3>
          {rows(sb.values, [['name', 'Name'], ['value', 'Value'], ['unit', 'Unit'], ['source', 'Source']],
            (i, k, v) => setStepBrief(current.name, (s) => { s.values[i]![k] = v; }), (i) => setStepBrief(current.name, (s) => { s.values.splice(i, 1); }), 'value')}
          {proposalsFor((i) => i.step === current.name && i.target === 'step.values')}
          <div><Button onClick={() => setStepBrief(current.name, (s) => { s.values.push({ name: '', value: '', unit: '', source: '' }); })}>Add a named value</Button></div>
        </section>
      </div>
    </div>;
  } else if (tab === 'routing') {
    body = <section className="grid gap-4">
      {view.shape.routingLabels.length > 0 && <p className="text-sm">The template names: {view.shape.routingLabels.map((l) => <StatusPill key={l} look="neutral">{l}</StatusPill>)}</p>}
      <h3 className="font-semibold">Queues{view.shape.needsQueues ? '' : ' (optional for this template)'}</h3>
      {rows(content.routing.queues, [['name', 'Queue'], ['usedFor', 'Used for'], ['acknowledgement', 'Acknowledgement target'], ['source', 'Source']],
        (i, k, v) => change((c) => { c.routing.queues[i]![k] = v; return c; }), (i) => change((c) => { c.routing.queues.splice(i, 1); return c; }), 'queue')}
      {proposalsFor((i) => i.target === 'routing.queues')}
      <div><Button onClick={() => change((c) => { c.routing.queues.push({ name: '', usedFor: '', acknowledgement: '', source: '' }); return c; })}>Add a queue</Button></div>
      <h3 className="font-semibold">Roles and people{view.shape.needsRoles ? '' : ' (optional for this template)'}</h3>
      {rows(content.routing.roles, [['role', 'Role'], ['who', 'Who'], ['mayDecide', 'May decide'], ['source', 'Source']],
        (i, k, v) => change((c) => { c.routing.roles[i]![k] = v; return c; }), (i) => change((c) => { c.routing.roles.splice(i, 1); return c; }), 'role')}
      {proposalsFor((i) => i.target === 'routing.roles')}
      <div><Button onClick={() => change((c) => { c.routing.roles.push({ role: '', who: '', mayDecide: '', source: '' }); return c; })}>Add a role</Button></div>
      <h3 className="font-semibold">Bank calendar</h3>
      <PickList id="time-zone" label="Time zone" choices={[{ value: '', label: 'Choose' }, ...allZones.map((z) => ({ value: z, label: z }))]} value={content.routing.timeZone}
        onChange={(v) => change((c) => { c.routing.timeZone = v; return c; })} />
      {proposalsFor((i) => i.target === 'routing.timeZone')}
    </section>;
  } else if (tab === 'accepted') {
    const pairs = view.shape.caseKinds.flatMap((k) => k.documents.map((d) => ({ kind: k.name, kindLabel: k.label ?? k.name, doc: d })));
    body = <section className="grid gap-3">
      {pairs.map(({ kind, kindLabel, doc }) => {
        const at = content.accepted.findIndex((a) => a.caseKind === kind && a.document === doc);
        const row = at >= 0 ? content.accepted[at]! : { caseKind: kind, document: doc, accepted: '', source: '' };
        const set = (k: 'accepted' | 'source', v: string) => change((c) => {
          const i = c.accepted.findIndex((a) => a.caseKind === kind && a.document === doc);
          if (i >= 0) c.accepted[i]![k] = v; else c.accepted.push({ ...row, [k]: v });
          return c;
        });
        return <div key={`${kind}/${doc}`} className="grid gap-2 rounded-lg border border-line p-3 sm:grid-cols-3">
          <div className="text-sm"><strong>{kindLabel}</strong><div>{doc}</div></div>
          <TextBox id={`accepted-${kind}-${doc}`} label="Accepted" value={row.accepted} onChange={(v) => set('accepted', v)} />
          <TextBox id={`accepted-source-${kind}-${doc}`} label="Source" help="The document and section" value={row.source} onChange={(v) => set('source', v)} />
        </div>;
      })}
      {!pairs.length && <p className="text-sm text-fg-muted">This template’s case kinds name no required documents.</p>}
    </section>;
  } else if (tab === 'confirm') {
    body = <section className="grid gap-3">
      {dirty && <Message kind="warning" title="Save your changes: the checks are for the saved Setup." />}
      <ReadinessCard title="Checks" lines={view.checks.map((c, i) => ({ id: `check-${i}`, label: c.text, done: c.ok, onOpen: () => setTab(c.tab as Tab) }))} />
      <div><Button look="main" onClick={confirm} disabled={pending || dirty || failing.length > 0 || Boolean(view.confirmed)}>{view.confirmed ? 'Setup confirmed' : view.reopened ? 'Confirm the corrected Setup' : 'Confirm setup'}</Button></div>
    </section>;
  }

  return <section className="grid min-w-0 gap-4" data-screen="setup-brief">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm">Template <strong>{view.shape.template.key}</strong> version {view.shape.template.version} · {view.confirmed && !dirty ? <StatusPill look="good">Confirmed</StatusPill> : <StatusPill look="attention">Draft</StatusPill>}</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={propose} disabled={pending || !content.documents.length}>Propose from the documents</Button>
        <Button look="main" onClick={save} disabled={pending || !dirty}>Save</Button>
      </div>
    </div>
    {openBacks.map((b) => <Message key={b.id} kind="warning" title={`Sent back by the RL Gym: ${b.requestedBy} (${ROLE_WORDS[b.role] ?? b.role.replace(/_/g, ' ')}), ${new Date(b.at).toLocaleString()}`}>
      <p>{b.reason}</p>
      <ul>{b.items.map((i, n) => <li key={n}>Step {i.stepKey}{i.stepName ? ` · ${i.stepName}` : ''}: {PART_WORDS[i.part] ?? i.part}{i.note ? ` · ${i.note}` : ''}</li>)}</ul>
    </Message>)}
    {view.reopened && <Message kind="information" title={`Setup is re-opened for correction (from revision ${view.reopened.fromRevision}).`}>
      <p>{view.reopened.reason}</p><p>{view.reopened.by} · {new Date(view.reopened.at).toLocaleString()}. Tasks keep revision {view.reopened.lastConfirmedRevision} until you confirm again.</p>
    </Message>}
    {view.confirmed && !dirty && <Message kind="information" title={`Setup confirmed for template version ${view.shape.template.version} (revision ${view.confirmed.revision}).`}>{view.confirmed.by} · {new Date(view.confirmed.at).toLocaleString()}
      <div className="mt-2"><Button onClick={() => setReopening(true)}>Re-open Setup to correct it</Button></div>
    </Message>}
    {reopening && <SidePanel title="Re-open Setup to correct it" onClose={() => setReopening(false)}>
      <LongTextBox id="reopen-reason" label="Why it is re-opened" required value={reopenReason} onChange={setReopenReason} limit={4000}
        help="Tasks keep the confirmed Setup until you confirm the corrected one. Tasks with rules on a changed step are flagged for their SME." />
      {openBacks.length > 0 && <MultiChoice id="reopen-send-backs" label="It answers these send-backs from the RL Gym"
        choices={openBacks.map((b) => ({ value: b.id, label: `${b.requestedBy}: ${b.reason.slice(0, 120)}` }))} value={answering} onChange={setAnswering} />}
      <Button look="main" disabled={pending || !reopenReason.trim()} onClick={reopen}>Re-open Setup</Button>
    </SidePanel>}
    {error && <Message kind="error" title={plain(error)}>{problems.length > 0 && <ul>{problems.slice(0, 8).map((p) => <li key={p}>{p}</li>)}</ul>}</Message>}
    {note && <Message kind="information" title={note} />}
    {proposal && <Message kind="information" title={`${proposal.items.length} proposals from the documents (${proposal.model}). Nothing is kept unless you accept it.`}>
      <p>{proposal.items.filter((i) => !judgements[i.id] || !isJudged(judgements[i.id]!, { replacementGiven: Boolean(judgements[i.id]!.words?.trim()) })).length} still to judge.{proposal.notes ? ` ${proposal.notes}` : ''}</p>
      <Button onClick={keep} disabled={!allJudged || pending}>Keep what I judged</Button>
    </Message>}
    <Tabs label="Project Setup" tabs={tabs} current={tab} onSelect={(t) => setTab(t as Tab)} line={TABS.find(([t]) => t === tab)![2]}>
      {body}
    </Tabs>
    {uploadOpen && <SidePanel title="Upload a document" onClose={() => setUploadOpen(false)}>
      <FileUpload id="setup-brief-document" label="Document"
        kinds={[{ name: 'Word', endings: ['.docx'] }, { name: 'PDF', endings: ['.pdf'] }, { name: 'Text', endings: ['.txt'] }, { name: 'Markdown', endings: ['.md'] }]}
        maxBytes={10 * 1024 * 1024} value={null} onChoose={choose} onRemove={() => undefined}
        help={uploading ? 'Reading the document.' : 'Word, PDF, text or Markdown. The sections are the document’s own numbers and headings.'} />
    </SidePanel>}
    {citing && current && <SidePanel title={`Cite the SOP for: ${current.name}`} onClose={() => setCiting(false)}>
      {sops.map((d) => <MultiChoice key={d.id} id={`cite-${d.id}`} label={d.name}
        choices={d.sections.map((s) => ({ value: sectionLabel(s), label: `${sectionLabel(s)} · ${s.text.slice(0, 140)}` }))}
        value={stepOf(current.name).sop.filter((c) => c.document === d.id).map((c) => c.section)}
        onChange={(v) => setStepBrief(current.name, (s) => { s.sop = [...s.sop.filter((c) => c.document !== d.id), ...v.map((section) => ({ document: d.id, section }))]; if (s.sop.length) s.notInSop = false; })} />)}
      <Button look="main" onClick={() => setCiting(false)}>Done</Button>
    </SidePanel>}
  </section>;
}

function FindingMappingFields({ step, outcome, onChange }: {
  step: StepBrief; outcome: boolean; onChange: (mapping: FindingMapping) => void;
}) {
  const mapping = step.findingMapping ?? { rules: [], otherwise: '' };
  const choices = [...new Set(step.findingValues.map((value) => value.trim()).filter(Boolean))]
    .map((value) => ({ value, label: value }));
  return <div className="grid gap-2">
    <h4 className="font-semibold">{outcome ? 'Decision from rule results' : 'Finding from rule results'}</h4>
    <p className="text-sm text-fg-muted">Rules are checked in the order shown. The first matching result sets the finding.</p>
    {mapping.rules.map((rule, index) => {
      const update = (changes: Partial<FindingRule>) => onChange({
        ...mapping, rules: mapping.rules.map((item, i) => i === index ? { ...item, ...changes } : item),
      });
      const statusChoices = RULE_RESULTS.map((choice) => ({ ...choice }));
      return <div key={index} className="grid gap-2 sm:grid-cols-4 sm:items-end">
        <PickList id={`mapping-scope-${index}`} label="Scope" value={rule.scope}
          choices={[{ value: 'step', label: 'This step' }, { value: 'case', label: 'Whole case' }]}
          onChange={(scope) => update({ scope: scope === 'case' ? 'case' : 'step' })} />
        <PickList id={`mapping-result-${index}`} label="Rule result" value={rule.status} choices={statusChoices}
          onChange={(status) => {
            const match = RULE_RESULTS.find((choice) => choice.value === status);
            if (match) update({ status: match.value });
          }} />
        <PickList id={`mapping-finding-${index}`} label="Finding" value={rule.value} choices={choices}
          onChange={(value) => update({ value })} />
        <Button onClick={() => onChange({ ...mapping, rules: mapping.rules.filter((_, i) => i !== index) })}>Remove condition</Button>
      </div>;
    })}
    <div><Button disabled={!choices.length || mapping.rules.length === 8} onClick={() =>
      onChange({ ...mapping, rules: [...mapping.rules, { scope: 'step', status: 'satisfied', value: '' }] })}>Add condition</Button></div>
    <PickList id="mapping-fallback" label={outcome ? 'Fallback decision' : 'Fallback finding'} required
      value={mapping.otherwise} choices={choices} onChange={(otherwise) => onChange({ ...mapping, otherwise })} />
  </div>;
}
