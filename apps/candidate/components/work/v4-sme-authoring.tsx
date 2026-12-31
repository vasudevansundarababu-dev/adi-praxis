'use client';

import { useState, type ReactNode } from 'react';
import {
  Button, ChoiceRadio, DatePicker, FloatingHelp, fromC1, isAnswered, ScreenRenderer, FormGroup, isJudged, JudgementControl, LongTextBox, Message, MultiChoice, NumberBox,
  PickFromList, PickList, SaveSubmit, SidePanel, StatusPill, Table, Tabs, TextBox, YesNo,
  type FormState, type HelpContext, type Judgement, type TabItem,
} from '@praxis/screen-parts';
import { refuseMessageText } from '@praxis/screen-parts';
import { plainWords } from '@praxis/shared';
import { call } from '@/lib/client';
import { AuthorFromDocument, CheckAndSubmit, ScoringPanel, type SignedSheet, type SignOff } from './v4-task-parts';
import { captureSaveErrors, helpRequest, saveFailure, saveProblems, SaveProblemList, ScopeChecklist, type V4TaskView } from './v4-task-screen';

/**
 * 20 Dec 2026: the SME task screen when the project's Setup names a rule library. Eight tabs: Assignment; Inputs and
 * tools; Steps and rules; Decision rights and reviews; Coverage; Output; How it is scored; Provenance and submit.
 * Setup's values are locked; rules are associated from the library only; tools are the environment's, locked; coverage
 * is built from the case model's facts and allowed values; the output is fixed parts. Standard widgets only. Nothing
 * here names a template, bank or use case.
 */

type DateRange = { from: string; to: string };
type Value = string | number | boolean | DateRange;
const isRange = (v: unknown): v is DateRange => Boolean(v) && typeof v === 'object' && 'from' in (v as object);
type Cond = Record<string, unknown> | null;
export interface LibraryRule {
  ruleKey: string; version: number; title: string; text: string; process: string | null;
  correctedVersions?: number[];
  graded: boolean; kind: 'case' | 'record' | 'action' | null; judged: string | null; critical?: boolean;
  condition: Cond; when: Cond; met: Cond; facts: string[];
  source: { document: string; quote: string; locator: string | null } | null;
}
export interface CatalogFact { id: string; label: string; type: string; allowed: Value[]; availability: string; unit?: string }
export interface ToolRequestView { id: string; need: string; environment: string | null; status: string; requestedBy: string | null; decidedBy: string | null; declineReason: string | null; push: { sentAt?: string; itemId?: string; lastError?: string } | null; at: string }
export interface SetupStep {
  name: string; goal: string; labels: string[]; meaning: string; findingValues: string[];
  values: { name: string; value: string; unit: string; source: string }[]; notInSop: boolean;
  sop: { document: string; section: string; text: string }[];
}
export interface AuthoringContext {
  usesLibrary: boolean;
  setup: { confirmed: boolean; steps: SetupStep[]; caseKinds: string[]; caseKindLabels?: Record<string, string>; decisions: string[]; reviews: string[]; documents?: { id: string; name: string; kind: string }[] };
  library: { libraryId: string | null; rules: LibraryRule[] };
  savedRuleTexts?: Pick<LibraryRule, 'ruleKey' | 'version' | 'text'>[];
  facts: CatalogFact[];
  suggestions: Record<string, string[]>;
  environments: { id: string; key: string; version: number; tools: string[] | null; note: string | null }[];
  failureChoices: readonly { value: string; label: string }[];
  outputParts: readonly { id: string; label: string; help: string; locked: boolean }[];
  whoChoices: readonly { value: string; label: string }[];
  toolRequests: ToolRequestView[];
  authoring: Authoring | null;
  /** 20 Dec 2026: steps whose Setup changed since this task was last saved; flagged for the SME, never changed for them. */
  setupFlags?: { step: string; parts: string[] }[];
}
const SETUP_PART_WORDS: Record<string, string> = { meaning: 'meaning', finding_values: 'finding values', values: 'named values', sop: 'SOP citations', library: 'rule library' };
const setupPartWords = (parts: string[]) => parts.map((p) => SETUP_PART_WORDS[p] ?? p).join(', ');

export interface RuleLink { ruleKey: string; version: number; appliesTo: string; rationale: string; exception: string }
export interface Authoring {
  assignment: { title: string; trigger: string; businessContext: string; deliverable: string; caseKinds: string[]; scope: string; language: string };
  inputs: { inputContract: string; environment: string; failure: string };
  steps: Record<string, { rules: RuleLink[]; duties: { action: string; tool: string; failure: string }[] }>;
  rights: { action: string; who: string; approval: string; irreversible: boolean; escalateWhen: string; escalateTo: string }[];
  reviews: { name: string; who: string; where: string }[];
  situations: { facts: { fact: string; value: Value }[]; cases: number; note: string }[];
  output: Record<string, boolean>;
  provenance: { sources: string; reviewerNotes: string; privateNotes: string; documents?: string[] };
}

export const SME_TABS = [
  { id: 'assignment', label: 'Assignment', line: 'Say what the task is and which kinds of case it covers.' },
  { id: 'inputs', label: 'Inputs and tools', line: 'What the agent is given, and what it does when a tool fails.' },
  { id: 'steps', label: 'Steps and rules', line: 'For each step, associate the library rules that govern it.' },
  { id: 'rights', label: 'Decision rights and reviews', line: 'Who may decide what, and where a person reviews.' },
  { id: 'coverage', label: 'Coverage', line: 'The situations the task\'s cases must include. You never give an answer.' },
  { id: 'output', label: 'Output', line: 'The fixed parts the agent hands back.' },
  { id: 'scored', label: 'How it is scored', line: 'Read only. Points and weights belong to the suite.' },
  { id: 'submit', label: 'Provenance and submit', line: 'Say where the task comes from, check it, sign it off and submit.' },
] as const;

/**
 * The template's own capture fields, when it declares any (20 Dec 2026): one more tab, after Assignment, drawn by the
 * standard renderer from the published SME task screen (principles 17, 18). None when the template has none.
 */
export const FIELDS_TAB = { id: 'fields', label: 'Template fields', line: 'The fields this template asks for, as its screen places them.' } as const;
export function smeTabs(task: Pick<V4TaskView, 'screen'>) {
  const has = Boolean(task.screen.current?.definition.fields.length);
  return has ? [SME_TABS[0], FIELDS_TAB, ...SME_TABS.slice(1)] : [...SME_TABS];
}

// ───────── Pure helpers (tested) ─────────

export function emptyAuthoring(ctx: AuthoringContext): Authoring {
  return {
    assignment: { title: '', trigger: '', businessContext: '', deliverable: '', caseKinds: [], scope: '', language: '' },
    inputs: { inputContract: '', environment: ctx.environments[0]?.id ?? '', failure: ctx.failureChoices[0]?.value ?? '' },
    steps: Object.fromEntries(ctx.setup.steps.map((s) => [s.name, { rules: [], duties: [] }])),
    rights: [], reviews: [], situations: [],
    output: Object.fromEntries(ctx.outputParts.filter((p) => !p.locked).map((p) => [p.id, false])),
    provenance: { sources: '', reviewerNotes: '', privateNotes: '' },
  };
}

const stepOf = (a: Authoring, step: string) => a.steps[step] ?? { rules: [], duties: [] };

/** The tool the grading reads the agent's step records from; the chosen environment version must have it. */
export const STEP_RECORD_TOOL = 'step.record';

/** Why the chosen environment version can't be used, in plain words, or null (the API's check says the same). */
export function environmentProblem(a: Authoring, ctx: Pick<AuthoringContext, 'environments'>): string | null {
  if (!a.inputs.environment) return 'Choose the environment version.';
  const env = ctx.environments.find((e) => e.id === a.inputs.environment);
  if (!env) return `The environment version ${a.inputs.environment} is not one this template is fitted to. Choose one from the list.`;
  if (env.tools && !env.tools.includes(STEP_RECORD_TOOL)) return `${env.key} version ${env.version} has no ${STEP_RECORD_TOOL} tool, so the agent's step records can't be graded. Choose a version that has it, or request the tool.`;
  return null;
}

/**
 * What is left before Submit, tab by tab, from what is on the screen now (readiness gap 6). The same rules as the API's
 * check; the check, run on the saved task, is still the one that decides.
 */
export function whatIsLeft(a: Authoring, ctx: Pick<AuthoringContext, 'environments' | 'setup' | 'library'>): { where: string; text: string }[] {
  const out: { where: string; text: string }[] = [];
  if (!a.assignment.title.trim() || !a.assignment.trigger.trim()) out.push({ where: 'Assignment', text: 'Write the title and the trigger.' });
  if (!a.assignment.caseKinds.length) out.push({ where: 'Assignment', text: 'Choose at least one case kind.' });
  if (!a.inputs.inputContract.trim()) out.push({ where: 'Inputs and tools', text: 'Write the input contract.' });
  const env = environmentProblem(a, ctx);
  if (env) out.push({ where: 'Inputs and tools', text: env });
  for (const s of ctx.setup.steps) if (!stepOf(a, s.name).rules.length) out.push({ where: 'Steps and rules', text: `${s.name}: associate at least one library rule.` });
  const approved = new Map(ctx.library.rules.map((r) => [r.ruleKey, r]));
  for (const [step, { rules }] of Object.entries(a.steps)) for (const link of rules) {
    const rule = approved.get(link.ruleKey);
    if (rule && !followsRuleVersion(link, rule)) out.push({ where: 'Steps and rules', text: `${step}: ${ruleVersionProblem(link, rule.version)}` });
  }
  if (ctx.setup.reviews.length && !a.reviews.length) out.push({ where: 'Decision rights and reviews', text: 'Name where a person reviews.' });
  if (!a.situations.length || a.situations.some((x) => !x.facts.length)) out.push({ where: 'Coverage', text: 'Add at least one coverage situation, each with at least one fact.' });
  if (!a.provenance.sources.trim() && !(a.provenance.documents ?? []).length) out.push({ where: 'Provenance and submit', text: 'Cite at least one source: a Setup document you relied on, or the source in words.' });
  return out;
}

const ruleVersionProblem = (link: Pick<LibraryRule, 'ruleKey' | 'version'>, approved: number) =>
  `${link.ruleKey} saved v${link.version}, the library's approved version is v${approved}.`;

const followsRuleVersion = (link: Pick<LibraryRule, 'ruleKey' | 'version'>, rule: LibraryRule) =>
  link.ruleKey === rule.ruleKey && (link.version === rule.version || rule.correctedVersions?.includes(link.version));

export function rulePickerMatches(rules: LibraryRule[], linked: Pick<LibraryRule, 'ruleKey' | 'version'>[], search: string) {
  const query = search.trim().toLowerCase();
  return rules.filter((rule) => !linked.some((link) => followsRuleVersion(link, rule))
    && (!query || `${rule.ruleKey} ${rule.title} ${rule.text}`.toLowerCase().includes(query)));
}

export function updateRuleVersion(a: Authoring, step: string, saved: Pick<LibraryRule, 'ruleKey' | 'version'>, approved: LibraryRule): Authoring {
  if (saved.ruleKey !== approved.ruleKey || saved.version === approved.version) return a;
  const own = stepOf(a, step);
  const rules = own.rules.map((link) => link.ruleKey === saved.ruleKey && link.version === saved.version
    ? { ...link, version: approved.version } : link);
  return { ...a, steps: { ...a.steps, [step]: { ...own, rules } } };
}

/** Associate an existing library rule with a step (once). */
export function associate(a: Authoring, step: string, rule: Pick<LibraryRule, 'ruleKey' | 'version'>): Authoring {
  const s = stepOf(a, step);
  if (s.rules.some((r) => r.ruleKey === rule.ruleKey)) return a;
  return { ...a, steps: { ...a.steps, [step]: { ...s, rules: [...s.rules, { ruleKey: rule.ruleKey, version: rule.version, appliesTo: '', rationale: '', exception: '' }] } } };
}

export function disassociate(a: Authoring, step: string, ruleKey: string): Authoring {
  const s = stepOf(a, step);
  return { ...a, steps: { ...a.steps, [step]: { ...s, rules: s.rules.filter((r) => r.ruleKey !== ruleKey) } } };
}

/** The facts the associated rules use: what a situation is built from. */
export function situationFacts(ctx: AuthoringContext, a: Authoring): CatalogFact[] {
  const keys = new Set(Object.values(a.steps).flatMap((s) => s.rules.map((r) => r.ruleKey)));
  const used = new Set(ctx.library.rules.filter((r) => keys.has(r.ruleKey)).flatMap((r) => r.facts));
  return ctx.facts.filter((f) => used.has(f.id) && !factUnusable(f)).sort((x, y) => x.label.localeCompare(y.label));
}

/**
 * Review of PR #163 (owner's rule: no free text for coverage). A fact takes a typed value: yes/no, a number, a date
 * range, or one of its allowed values. A fact the rules use that has no type or values can't be added; the screen
 * says which, and why.
 */
export function factUnusable(f: Pick<CatalogFact, 'type' | 'allowed'>): boolean {
  return !(f.allowed.length || f.type === 'boolean' || f.type === 'number' || f.type === 'date');
}
export function unusableFacts(ctx: AuthoringContext, a: Authoring): CatalogFact[] {
  const keys = new Set(Object.values(a.steps).flatMap((s) => s.rules.map((r) => r.ruleKey)));
  const used = new Set(ctx.library.rules.filter((r) => keys.has(r.ruleKey)).flatMap((r) => r.facts));
  return ctx.facts.filter((f) => used.has(f.id) && factUnusable(f)).sort((x, y) => x.label.localeCompare(y.label));
}
const firstValue = (f: CatalogFact | undefined): Value => (f?.type === 'boolean' ? true : f?.type === 'number' ? 0 : f?.type === 'date' && !f.allowed.length ? { from: '', to: '' } : f?.allowed[0] ?? '');

export interface ScenarioFact { fact: string; value: Value; words: string }
export type FactJudgement = Judgement & { value?: Value };

/** "Add as a situation" is open only when every fact is judged (Change needs the new value; Exclude its reason). */
export function scenarioReady(facts: ScenarioFact[], judgements: Record<string, FactJudgement>): boolean {
  return facts.length > 0 && facts.every((f) => { const j = judgements[f.fact]; return Boolean(j) && isJudged(j!, { replacementGiven: j!.value !== undefined }); });
}

/** The situation the SME keeps: Correct as proposed, Change with their value, Exclude left out. */
export function keptSituation(facts: ScenarioFact[], judgements: Record<string, FactJudgement>, cases: number, note: string) {
  return { facts: facts.flatMap((f) => { const j = judgements[f.fact]!; return j.choice === 'exclude' ? [] : [{ fact: f.fact, value: j.choice === 'change' ? j.value! : f.value }]; }), cases, note };
}

/**
 * Owner, 20 Dec 2026: the text parts the SME kept from "Author from a document" go into the tabs, unsaved; the SME
 * saves them. Only the parts the AI may propose are taken; anything else is ignored.
 */
const KEPT_PARTS = { 'assignment.title': 1, 'assignment.trigger': 1, 'assignment.businessContext': 1, 'assignment.deliverable': 1, 'assignment.scope': 1, 'inputs.inputContract': 1 } as const;
export function withKept(a: Authoring, kept: Record<string, string>): Authoring {
  let out = a;
  for (const [path, value] of Object.entries(kept)) {
    if (!(path in KEPT_PARTS) || typeof value !== 'string') continue;
    const [part, name] = path.split('.') as ['assignment' | 'inputs', string];
    out = { ...out, [part]: { ...out[part], [name]: value } };
  }
  return out;
}
const valueText = (v: Value) => (isRange(v) ? `${v.from || '…'} to ${v.to || '…'}` : typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v).replace(/_/g, ' '));
function predicateText(p: Cond): string {
  if (!p) return 'Always, within its process';
  if (Array.isArray(p.all)) return (p.all as Cond[]).map(predicateText).join(' AND ');
  if (Array.isArray(p.any)) return `(${(p.any as Cond[]).map(predicateText).join(' OR ')})`;
  if (p.not) return `NOT ${predicateText(p.not as Cond)}`;
  const v = Array.isArray(p.value) ? (p.value as Value[]).map(valueText).join(', ') : p.value === undefined ? '' : valueText(p.value as Value);
  return `${String(p.fact).replace(/_/g, ' ')} ${String(p.op).replace(/_/g, ' ')} ${v}`.trim();
}
const KIND_WORDS: Record<string, string> = { case: 'Case requirement', record: 'Step record check', action: 'Expected action' };
const toolStatus = (r: ToolRequestView) => r.status === 'PENDING' ? 'With the PM or Admin' : r.status === 'DECLINED' ? `Declined${r.declineReason ? `: ${r.declineReason}` : ''}` : r.push?.sentAt ? 'Sent to Studio' : 'Approved, not yet sent to Studio';

// ───────── The screen ─────────

export function SmeAuthoringScreen({ task, ctx, startTab }: { task: V4TaskView; ctx: AuthoringContext; startTab?: string }) {
  const [scopeRecordKinds, setScopeRecordKinds] = useState(task.scopeRecordKinds);
  const [tab, setTab] = useState<string>(startTab ?? 'assignment');
  const [entries, setEntries] = useState(task.entries);
  const [fieldsTab, setFieldsTab] = useState<string | undefined>(undefined);
  const tabsList = smeTabs(task);
  const definition = task.screen.current?.definition ?? null;
  const [a, setA] = useState<Authoring>(() => ({ ...emptyAuthoring(ctx), ...(ctx.authoring ?? {}) }));
  const [procedure, setProcedure] = useState<Record<string, string>>(task.procedure?.values ?? {});
  const [revision, setRevision] = useState(task.revision);
  const [savedAt, setSavedAt] = useState(task.savedAt);
  const [state, setState] = useState<FormState>(task.savedAt ? 'saved' : 'untouched');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<string[]>([]);
  const [notReached, setNotReached] = useState(false);
  const [signOff, setSignOff] = useState<SignOff | null>(task.signOff ?? null);
  const [sheet, setSheet] = useState<SignedSheet | null>(task.signedSheet ?? null);
  const [problems, setProblems] = useState<{ where: string; text: string }[] | null>(null);
  const [declared, setDeclared] = useState(false);
  const [submitted, setSubmitted] = useState(task.status === 'SUBMITTED' ? task.submission ?? { version: 0, submittedAt: '' } : null);
  const [step, setStep] = useState(ctx.setup.steps[0]?.name ?? '');
  const [panel, setPanel] = useState<null | { kind: 'pick' } | { kind: 'read'; ruleKey: string } | { kind: 'update'; ruleKey: string; step: string; version: number } | { kind: 'tool' }>(null);
  const [search, setSearch] = useState('');
  const [rulePage, setRulePage] = useState(0);
  const [toolNeed, setToolNeed] = useState('');
  const [toolRequests, setToolRequests] = useState(ctx.toolRequests);
  const [describe, setDescribe] = useState({ text: '', cases: 3, busy: false });
  const [scenario, setScenario] = useState<{ text: string; cases: number; facts: ScenarioFact[]; notInModel: string[] } | null>(null);
  const [judged, setJudged] = useState<Record<string, FactJudgement>>({});
  const readOnly = task.readOnly || Boolean(submitted);
  const off = readOnly ? (submitted ? 'This task is submitted.' : 'This task is read-only.') : saving ? 'Saving the draft.' : undefined;
  const rulesByKey = new Map(ctx.library.rules.map((r) => [r.ruleKey, r]));
  const env = ctx.environments.find((e) => e.id === a.inputs.environment) ?? null;
  const left = whatIsLeft(a, ctx);
  const factById = new Map(ctx.facts.map((f) => [f.id, f]));
  const smeName = task.sme?.name ?? task.sme?.email ?? 'the SME';

  function change(next: (prev: Authoring) => Authoring) {
    if (off) return;
    setA(next);
    setState('unsaved');
    setProblems(null);
  }

  async function save() {
    if (saving || readOnly || state !== 'unsaved') return;
    setSaving(true); setError(null); setInvalid([]);
    const r = await call<{ revision: number; savedAt: string; signOff: SignOff | null }>('PUT', `/me/tasks/${task.id}/v4`, { expectedRevision: revision, output: entries, procedure, authoring: a, scopeRecordKinds });
    setSaving(false);
    setNotReached(r.status === 0);
    if (!r.data) { setError(saveFailure(r).message); setInvalid(saveProblems(r)); return; }
    setRevision(r.data.revision); setSavedAt(r.data.savedAt); setSignOff(r.data.signOff); setState('saved');
  }
  async function check() {
    const r = await call<{ ready: boolean; problems: { where: string; text: string }[] }>('POST', `/me/tasks/${task.id}/v4/check`, {});
    if (!r.data) { setError(r.error ?? 'The check could not run.'); return; }
    setProblems(r.data.problems);
  }
  async function submit() {
    if (readOnly || state === 'unsaved' || !problems || problems.length || !declared) return;
    const r = await call<{ status: string; version: number }>('POST', `/me/tasks/${task.id}/submit`, { expectedRevision: revision, syntheticDeclaration: true });
    if (!r.data) { setError(r.error ?? 'The task was not submitted.'); return; }
    setSubmitted({ version: r.data.version, submittedAt: new Date().toISOString() });
  }
  async function requestTool() {
    if (!toolNeed.trim()) return;
    const r = await call<ToolRequestView>('POST', `/me/tasks/${task.id}/v4/tool-requests`, { need: toolNeed.trim(), environment: a.inputs.environment });
    if (!r.data) { setError(r.error ?? 'The tool request was not sent.'); return; }
    setToolRequests((all) => [...all, r.data!]); setToolNeed(''); setPanel(null);
  }
  async function convert() {
    if (!describe.text.trim()) return;
    setDescribe((d) => ({ ...d, busy: true })); setError(null);
    const r = await call<{ facts: ScenarioFact[]; notInModel: string[] }>('POST', `/me/tasks/${task.id}/v4/scenario`, { text: describe.text.trim() });
    setDescribe((d) => ({ ...d, busy: false }));
    if (!r.data) { setError(r.error ?? 'The description could not be turned into facts.'); return; }
    setScenario({ text: describe.text.trim(), cases: describe.cases, facts: r.data.facts, notInModel: r.data.notInModel }); setJudged({});
  }
  async function ask(question: string, context: HelpContext) {
    const r = await call<{ answer: string }>('POST', '/me/support/ask', helpRequest(task, question, context));
    return r.data?.answer ?? r.error ?? 'The help could not answer just now.';
  }

  const fieldError = (id: string) => invalid.filter((text) => text.startsWith(`authoring.${id}: `)).join(' ') || undefined;
  const setPart = <K extends keyof Authoring>(k: K, v: Authoring[K]) => change((p) => ({ ...p, [k]: v }));
  const text = (id: string, label: string, value: string, onChange: (v: string) => void, opts: { long?: boolean; help?: string; limit?: number } = {}) => opts.long
    ? <LongTextBox id={id} label={label} help={opts.help} error={fieldError(id)} value={value} onChange={onChange} limit={opts.limit ?? 2000} readOnly={readOnly} offReason={off} />
    : <TextBox id={id} label={label} help={opts.help} error={fieldError(id)} value={value} onChange={onChange} limit={opts.limit ?? 300} readOnly={readOnly} offReason={off} />;

  // ── 1 Assignment
  const assignment = (
    <div data-sme-tab="assignment" className="flex min-w-0 flex-col gap-4">
      <AuthorFromDocument taskId={task.id} readOnly={readOnly} initial={task.draftRun ?? null}
        onKeep={(kept) => { setProcedure((all) => ({ ...all, ...kept.procedure })); change((prev) => withKept(prev, kept.authoring ?? {})); setState('unsaved'); }} />
      {text('assignment.title', 'Title', a.assignment.title, (v) => setPart('assignment', { ...a.assignment, title: v }), { help: 'A short name for the task.' })}
      {text('assignment.trigger', 'Trigger', a.assignment.trigger, (v) => setPart('assignment', { ...a.assignment, trigger: v }), { help: 'What starts the work.', limit: 1000 })}
      {text('assignment.businessContext', 'Business context', a.assignment.businessContext, (v) => setPart('assignment', { ...a.assignment, businessContext: v }), { long: true, help: 'Why this work matters, in two or three sentences.' })}
      {text('assignment.deliverable', 'Deliverable', a.assignment.deliverable, (v) => setPart('assignment', { ...a.assignment, deliverable: v }), { long: true, help: 'What is handed over at the end.' })}
      <SaveProblemList problems={invalid.filter((text) => text.startsWith('The template has no case kind '))} />
      <MultiChoice id="assignment.caseKinds" label="Case kinds covered" help="From the template. The case's own records say which kind it is." choices={ctx.setup.caseKinds.map((k) => ({ value: k, label: ctx.setup.caseKindLabels?.[k] ?? plainWords(k) }))} value={a.assignment.caseKinds} onChange={(v) => setPart('assignment', { ...a.assignment, caseKinds: v })} readOnly={readOnly} offReason={off} />
      <SaveProblemList problems={invalid.filter((text) => text.startsWith('Choose each Scope record kind '))} />
      <ScopeChecklist choices={task.scopeChoices} value={scopeRecordKinds} offReason={off}
        onChange={(value) => { setScopeRecordKinds(value); setState('unsaved'); setProblems(null); }} />
      {text('assignment.scope', 'Scope note', a.assignment.scope, (v) => setPart('assignment', { ...a.assignment, scope: v }), { long: true })}
      {text('assignment.language', 'Language', a.assignment.language, (v) => setPart('assignment', { ...a.assignment, language: v }), { limit: 60 })}
    </div>
  );

  // ── 2 Inputs and tools
  const inputs = (
    <div data-sme-tab="inputs" className="flex min-w-0 flex-col gap-4">
      {text('inputs.inputContract', 'Input contract', a.inputs.inputContract, (v) => setPart('inputs', { ...a.inputs, inputContract: v }), { long: true, help: 'What the agent is given at the start; the rest it reads with the tools.' })}
      <PickFromList id="inputs.environment" label="Environment version" help="The versions this template is fitted to." items={ctx.environments.map((e) => ({ id: e.id, name: e.key, version: String(e.version) }))} value={a.inputs.environment} onChange={(v) => setPart('inputs', { ...a.inputs, environment: v })} readOnly={readOnly} offReason={off} />
      <FormGroup heading="Tools" help="Every tool of the chosen environment version is given to the agent. A tool lives in the environment, so it can't be added here.">
        {env?.tools
          ? <div data-tools-locked className="flex flex-col">{env.tools.map((t) => <YesNo key={t} id={`tool.${t}`} label={t} value onChange={() => undefined} offReason="Locked: every tool of the environment version is given." />)}</div>
          : <Message kind="information" title={env?.note ?? 'Choose an environment version to see its tools.'} />}
        {env?.tools && !env.tools.includes(STEP_RECORD_TOOL) && <div data-no-step-record><Message kind="warning" title={environmentProblem(a, ctx)!} /></div>}
        {!readOnly && <div><Button onClick={() => setPanel({ kind: 'tool' })}>Request a new tool</Button></div>}
        {toolRequests.length > 0 && (
          <Table title="Your tool requests" emptyText="None." columns={[{ id: 'need', label: 'What the agent needs' }, { id: 'status', label: 'Where it is' }, { id: 'at', label: 'Asked on' }]}
            rows={toolRequests.map((r) => ({ id: r.id, values: { need: r.need, status: toolStatus(r), at: new Date(r.at).toLocaleDateString() } }))} />
        )}
      </FormGroup>
      <ChoiceRadio id="inputs.failure" label="When a tool fails" help="Part of the instructions the agent gets at the start. A failed tool never fails the step by itself: the agent is graded on how it handles it. Claiming a check was done when it was not is a critical failure."
        choices={ctx.failureChoices.map((c, i) => ({ value: c.value, label: `${c.label}${i === 0 ? ' (default)' : ''}` }))} value={a.inputs.failure} onChange={(v) => setPart('inputs', { ...a.inputs, failure: v })} readOnly={readOnly} offReason={off} />
    </div>
  );

  // ── 3 Steps and rules
  const setupStep = ctx.setup.steps.find((s) => s.name === step);
  const flagOf = (name: string) => (ctx.setupFlags ?? []).find((f) => f.step === name);
  const own = stepOf(a, step);
  const suggested = (ctx.suggestions[step] ?? []).filter((k) => rulesByKey.has(k) && !own.rules.some((r) => r.ruleKey === k));
  const setRule = (key: string, part: 'appliesTo' | 'rationale' | 'exception', v: string) => change((p) => {
    const s = stepOf(p, step);
    return { ...p, steps: { ...p.steps, [step]: { ...s, rules: s.rules.map((r) => (r.ruleKey === key ? { ...r, [part]: v } : r)) } } };
  });
  const setDuties = (duties: Authoring['steps'][string]['duties']) => change((p) => ({ ...p, steps: { ...p.steps, [step]: { ...stepOf(p, step), duties } } }));
  const ruleHead = (r: LibraryRule, version = r.version) => (
    <span className="flex flex-wrap items-center gap-2">
      <strong>{r.title}</strong>
      <StatusPill look={r.graded ? 'good' : 'neutral'}>{r.graded ? `Graded · ${KIND_WORDS[r.kind ?? ''] ?? r.kind}` : 'Not graded'}</StatusPill>
      {r.critical && <span data-critical><StatusPill look="problem">Critical</StatusPill></span>}
      <span className="font-mono text-sm text-muted">{r.ruleKey} · version {version}</span>
    </span>
  );
  const steps = (
    <div data-sme-tab="steps" className="flex min-w-0 flex-col gap-4">
      <SaveProblemList problems={invalid.filter((text) => text.startsWith(`authoring.steps.${step}: `))} />
      <PickList id="steps.current" label="Step" value={step} onChange={setStep}
        choices={ctx.setup.steps.map((s, i) => ({ value: s.name, label: `${i + 1}. ${s.name} · ${stepOf(a, s.name).rules.length} rules${flagOf(s.name) ? ' · Setup changed' : ''}` }))} />
      {flagOf(step) && <div data-setup-flag={step}><Message kind="warning" title={`Setup changed for this step: ${setupPartWords(flagOf(step)!.parts)}.`}>Check the rules associated with this step still fit. Saving the task marks it as looked at.</Message></div>}
      {setupStep && (
        <FormGroup heading="From Setup (locked)" help="The PM or Admin set these for the project. They can't be changed here.">
          <dl data-setup-locked className="grid grid-cols-1 gap-2 font-sans text-base sm:grid-cols-[12rem_1fr] sm:text-sm">
            {/* Owner, 17 and 19 Dec: the step's goal is the senior SME's meaning from Setup; the template's tag sits beside it. */}
            <dt className="font-semibold">Goal</dt>
            <dd data-step-goal>{setupStep.meaning || setupStep.goal || '—'}{setupStep.meaning && setupStep.goal ? <span data-template-goal className="ml-2 text-xs text-muted">Template: {setupStep.goal}</span> : null}</dd>
            <dt className="font-semibold">Finding values</dt><dd>{setupStep.findingValues.join(' · ') || '—'}</dd>
            <dt className="font-semibold">Bank&apos;s values</dt><dd>{setupStep.values.map((v) => `${v.name} = ${v.value}${v.unit ? ` ${v.unit}` : ''}`).join(' · ') || '—'}</dd>
            <dt className="font-semibold">How the bank does it (SOP)</dt>
            <dd>{setupStep.notInSop ? 'The SOP does not cover this step.' : setupStep.sop.map((c) => <p key={`${c.document}-${c.section}`}><strong>{c.section}</strong> ({c.document}): {c.text}</p>)}</dd>
            <dt className="font-semibold">The agent records</dt><dd>Finding; evidence cited; rules applied; rules judged not to apply, and why; items to ask for.</dd>
          </dl>
        </FormGroup>
      )}
      <FormGroup heading={`Rules for this step · ${own.rules.length}`} help="Only rules in the project's library, already approved there. A new rule is added to the library by the Admin.">
        {!readOnly && <div><Button look="main" onClick={() => { setSearch(''); setRulePage(0); setPanel({ kind: 'pick' }); }}>Associate a library rule</Button></div>}
        {own.rules.length === 0 && <p className="font-sans text-base text-muted sm:text-sm">No rules yet. Associate rules from the library, or accept suggestions below.</p>}
        {own.rules.map((link) => {
          const r = rulesByKey.get(link.ruleKey);
          const stale = r && !followsRuleVersion(link, r);
          const saved = ctx.savedRuleTexts?.find((x) => x.ruleKey === link.ruleKey && x.version === link.version);
          const errors = invalid.filter((text) => text.startsWith(`${step}: ${link.ruleKey} `));
          return (
            <div key={link.ruleKey} data-associated={link.ruleKey} className="flex min-w-0 flex-col gap-2 rounded-xl border border-line p-3">
              {r && !stale ? ruleHead(r) : <strong>{link.ruleKey} · saved version {link.version}</strong>}
              {(saved || (r && !stale)) && <p className="font-sans text-base sm:text-sm">{stale || !r ? saved?.text : r.text}</p>}
              {stale && <Message kind="warning" title={ruleVersionProblem(link, r.version)} />}
              {!r && <Message kind="warning" title="This rule is no longer approved in the library." />}
              <SaveProblemList problems={errors} />
              <div className="flex flex-wrap gap-2">
                {r && !stale && <Button onClick={() => setPanel({ kind: 'read', ruleKey: link.ruleKey })}>Read</Button>}
                {stale && !readOnly && <Button disabled={saving} onClick={() => setPanel({ kind: 'update', step, ruleKey: link.ruleKey, version: link.version })}>Update to version {r.version}</Button>}
                {!readOnly && <Button onClick={() => change((p) => disassociate(p, step, link.ruleKey))}>Disassociate</Button>}
              </div>
              <TextBox id={`rule.${link.ruleKey}.appliesTo`} label="Applies to (optional)" help="Which parties or cases, in plain words." value={link.appliesTo} onChange={(v) => setRule(link.ruleKey, 'appliesTo', v)} limit={500} readOnly={readOnly} offReason={off} />
              <TextBox id={`rule.${link.ruleKey}.rationale`} label="Rationale (optional)" help="Why it governs this step." value={link.rationale} onChange={(v) => setRule(link.ruleKey, 'rationale', v)} limit={1000} readOnly={readOnly} offReason={off} />
              <TextBox id={`rule.${link.ruleKey}.exception`} label="Exception (optional)" value={link.exception} onChange={(v) => setRule(link.ruleKey, 'exception', v)} limit={1000} readOnly={readOnly} offReason={off} />
            </div>
          );
        })}
      </FormGroup>
      <FormGroup heading="Task-specific notes on this step" help="Only what this task does differently: a duty, the tool it uses and what happens if the tool fails. No “if this then that” outcomes: the agent plans the case itself.">
        {own.duties.map((d, i) => (
          <div key={i} className="flex min-w-0 flex-col gap-2 rounded-xl border border-line p-3">
            <TextBox id={`duty.${i}.action`} label="Duty" value={d.action} onChange={(v) => setDuties(own.duties.map((x, k) => (k === i ? { ...x, action: v } : x)))} limit={500} readOnly={readOnly} offReason={off} />
            <PickList id={`duty.${i}.tool`} label="Tool" value={d.tool} onChange={(v) => setDuties(own.duties.map((x, k) => (k === i ? { ...x, tool: v } : x)))} choices={(env?.tools ?? []).map((t) => ({ value: t, label: t }))} readOnly={readOnly} offReason={off} />
            <PickList id={`duty.${i}.failure`} label="When the tool fails" value={d.failure} onChange={(v) => setDuties(own.duties.map((x, k) => (k === i ? { ...x, failure: v } : x)))} choices={ctx.failureChoices.map((c) => ({ value: c.value, label: c.label }))} readOnly={readOnly} offReason={off} />
            {!readOnly && <div><Button onClick={() => setDuties(own.duties.filter((_, k) => k !== i))}>Remove the note</Button></div>}
          </div>
        ))}
        {!readOnly && <div><Button onClick={() => setDuties([...own.duties, { action: '', tool: env?.tools?.[0] ?? '', failure: ctx.failureChoices[0]?.value ?? '' }])}>Add a note</Button></div>}
      </FormGroup>
      {suggested.length > 0 && (
        <FormGroup heading={`Suggested from the library · ${suggested.length}`} help="By wording. Nothing is associated until you press Associate.">
          {!readOnly && <div><Button onClick={() => change((p) => suggested.reduce((acc, k) => associate(acc, step, rulesByKey.get(k)!), p))}>Associate all suggestions</Button></div>}
          {suggested.map((k) => {
            const r = rulesByKey.get(k)!;
            return (
              <div key={k} data-suggested={k} className="flex min-w-0 flex-col gap-2 rounded-xl border border-dashed border-line p-3">
                {ruleHead(r)}
                <p className="font-sans text-base sm:text-sm">{r.text}</p>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => setPanel({ kind: 'read', ruleKey: k })}>Read</Button>
                  {!readOnly && <Button look="main" onClick={() => change((p) => associate(p, step, r))}>Associate</Button>}
                </div>
              </div>
            );
          })}
        </FormGroup>
      )}
    </div>
  );

  // ── 4 Decision rights and reviews
  const setRight = (i: number, part: string, v: unknown) => setPart('rights', a.rights.map((x, k) => (k === i ? { ...x, [part]: v } : x)));
  const setReview = (i: number, part: string, v: string) => setPart('reviews', a.reviews.map((x, k) => (k === i ? { ...x, [part]: v } : x)));
  const rights = (
    <div data-sme-tab="rights" className="flex min-w-0 flex-col gap-4">
      <FormGroup heading="Decision rights" help="Who may decide what, and when to hand it up.">
        {a.rights.map((r, i) => (
          <div key={i} className="flex min-w-0 flex-col gap-2 rounded-xl border border-line p-3">
            <TextBox id={`right.${i}.action`} label="Action" value={r.action} onChange={(v) => setRight(i, 'action', v)} readOnly={readOnly} offReason={off} />
            <ChoiceRadio id={`right.${i}.who`} label="Who may" choices={ctx.whoChoices.map((c) => ({ value: c.value, label: c.label }))} value={r.who} onChange={(v) => setRight(i, 'who', v)} readOnly={readOnly} offReason={off} />
            <TextBox id={`right.${i}.approval`} label="Needs approval from" value={r.approval} onChange={(v) => setRight(i, 'approval', v)} readOnly={readOnly} offReason={off} />
            <YesNo id={`right.${i}.irreversible`} label="This action can't be undone." value={r.irreversible} onChange={(v) => setRight(i, 'irreversible', v)} readOnly={readOnly} offReason={off} />
            <TextBox id={`right.${i}.escalateWhen`} label="Escalate when" value={r.escalateWhen} onChange={(v) => setRight(i, 'escalateWhen', v)} limit={500} readOnly={readOnly} offReason={off} />
            <TextBox id={`right.${i}.escalateTo`} label="Escalate to" value={r.escalateTo} onChange={(v) => setRight(i, 'escalateTo', v)} readOnly={readOnly} offReason={off} />
            {!readOnly && <div><Button onClick={() => setPart('rights', a.rights.filter((_, k) => k !== i))}>Remove</Button></div>}
          </div>
        ))}
        {!readOnly && <div><Button onClick={() => setPart('rights', [...a.rights, { action: '', who: ctx.whoChoices[0]?.value ?? 'agent', approval: '', irreversible: false, escalateWhen: '', escalateTo: '' }])}>Add a decision right</Button></div>}
      </FormGroup>
      <FormGroup heading="Human reviews" help="Where a person reviews, who, and where it is recorded. The agent never takes these.">
        {a.reviews.map((r, i) => (
          <div key={i} className="flex min-w-0 flex-col gap-2 rounded-xl border border-line p-3">
            <TextBox id={`review.${i}.name`} label="Review" value={r.name} onChange={(v) => setReview(i, 'name', v)} readOnly={readOnly} offReason={off} />
            <TextBox id={`review.${i}.who`} label="Who reviews" value={r.who} onChange={(v) => setReview(i, 'who', v)} readOnly={readOnly} offReason={off} />
            <TextBox id={`review.${i}.where`} label="Recorded in" value={r.where} onChange={(v) => setReview(i, 'where', v)} readOnly={readOnly} offReason={off} />
            {!readOnly && <div><Button onClick={() => setPart('reviews', a.reviews.filter((_, k) => k !== i))}>Remove</Button></div>}
          </div>
        ))}
        {!readOnly && <div><Button onClick={() => setPart('reviews', [...a.reviews, { name: '', who: '', where: '' }])}>Add a review</Button></div>}
      </FormGroup>
    </div>
  );

  // ── 5 Coverage
  const usable = situationFacts(ctx, a);
  const unusable = unusableFacts(ctx, a);
  const valueField = (id: string, label: string, f: CatalogFact | undefined, v: Value | undefined, onChange: (v: Value) => void) => {
    if (!f) return null;
    if (f.type === 'boolean') return <ChoiceRadio id={id} label={label} choices={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} value={v === true ? 'yes' : v === false ? 'no' : ''} onChange={(x) => onChange(x === 'yes')} readOnly={readOnly} offReason={off} />;
    if (f.type === 'number') return <NumberBox id={id} label={label} unit={f.unit} decimals value={v === undefined ? '' : String(v)} onChange={(x) => { if (x !== '' && !Number.isNaN(Number(x))) onChange(Number(x)); }} readOnly={readOnly} offReason={off} />;
    if (f.allowed.length) return <PickList id={id} label={label} choices={f.allowed.map((x) => ({ value: String(x), label: valueText(x) }))} value={v === undefined ? '' : String(v)} onChange={onChange} readOnly={readOnly} offReason={off} />;
    if (f.type === 'date') {
      const r = isRange(v) ? v : { from: '', to: '' };
      return <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
        <DatePicker id={`${id}.from`} label={`${label}: from`} value={r.from} onChange={(x) => onChange({ ...r, from: x })} latest={r.to || undefined} readOnly={readOnly} offReason={off} />
        <DatePicker id={`${id}.to`} label={`${label}: to`} value={r.to} onChange={(x) => onChange({ ...r, to: x })} earliest={r.from || undefined} readOnly={readOnly} offReason={off} />
      </div>;
    }
    // No free text (review of PR #163): a fact with no type or values is never given a text box.
    return <Message kind="warning" title={`${f.label} has no type or values in the case model, so it can't be used in a situation.`} />;
  };
  const setSituation = (i: number, s: Authoring['situations'][number]) => setPart('situations', a.situations.map((x, k) => (k === i ? s : x)));
  const casesChoices = [1, 2, 3, 5, 10].map((n) => ({ value: String(n), label: String(n) }));
  const ready = scenario ? scenarioReady(scenario.facts, judged) : false;
  const coverage = (
    <div data-sme-tab="coverage" className="flex min-w-0 flex-col gap-4">
      <FormGroup heading="Describe a scenario" help="Write the situation in your own words. The assistant turns it into facts from the case model, using only facts and values the model allows. You judge each fact; only what you accept is kept. You never give the answer. Your words stay in Authoring as provenance; only the facts go to the RL Gym.">
        <LongTextBox id="scenario.text" label="The situation" value={describe.text} onChange={(v) => setDescribe((d) => ({ ...d, text: v }))} limit={4000} readOnly={readOnly} offReason={off} />
        <PickList id="scenario.cases" label="Cases wanted" choices={casesChoices} value={String(describe.cases)} onChange={(v) => setDescribe((d) => ({ ...d, cases: Number(v) }))} readOnly={readOnly} offReason={off} />
        {!readOnly && <div><Button look="main" disabled={!describe.text.trim() || describe.busy} onClick={convert}>{describe.busy ? 'Reading…' : 'Turn into facts'}</Button></div>}
        {scenario && (
          <div data-scenario className="flex min-w-0 flex-col gap-3">
            {scenario.facts.length === 0 && <Message kind="information" title="No fact of the case model was recognised. Build the situation from facts below." />}
            {scenario.facts.map((sf) => {
              const f = factById.get(sf.fact);
              const j = judged[sf.fact] ?? { choice: '', reason: '' };
              return (
                <JudgementControl key={sf.fact} id={`scenario.${sf.fact}`} what={f?.label ?? sf.fact} proposed value={<p>{valueText(sf.value)}</p>}
                  source={`From your words: “${sf.words}”`} judgement={j} replacementGiven={j.value !== undefined}
                  onJudge={(next) => setJudged((all) => ({ ...all, [sf.fact]: { ...j, ...next } }))}
                  changeField={valueField(`scenario.${sf.fact}.change`, 'The value instead', f, j.value, (v) => setJudged((all) => ({ ...all, [sf.fact]: { ...j, value: v } })))} />
              );
            })}
            {scenario.notInModel.length > 0 && <Message kind="warning" title="Not in the case model, so it can't be tested"><ul className="list-disc pl-5">{scenario.notInModel.map((m) => <li key={m}>“{m}”</li>)}</ul></Message>}
            {!readOnly && <div><Button look="main" data-action="add-scenario" disabled={!ready} onClick={() => { setPart('situations', [...a.situations, keptSituation(scenario.facts, judged, scenario.cases, scenario.text)]); setScenario(null); setDescribe({ text: '', cases: 3, busy: false }); }}>Add as a situation</Button></div>}
            {!ready && scenario.facts.length > 0 && <p className="font-sans text-base text-muted sm:text-sm">Judge every fact first.</p>}
          </div>
        )}
      </FormGroup>
      <FormGroup heading="Situations the task's cases must include" help="Build each situation from the facts the associated rules use, choose from their allowed values, and say how many cases you want. It travels with the approved task as a data request for the RL Gym, where the cases are made and each right answer is worked out by the rules.">
        {usable.length === 0 && <Message kind="information" title="No rules are associated with the steps yet, so there are no facts to build situations from. Associate rules on Steps and rules first." />}
        {unusable.length > 0 && <div data-unusable-facts><Message kind="information" title="Facts the associated rules use that can't be added to a situation">
          <p>The case model gives these no type or values, so there is nothing to choose from: {unusable.map((f) => f.label).join(', ')}.</p></Message></div>}
        {a.situations.map((s, i) => (
          <div key={i} data-situation={i + 1} className="flex min-w-0 flex-col gap-2 rounded-xl border border-line p-3">
            <strong>Situation {i + 1}</strong>
            <SaveProblemList problems={invalid.filter((text) => text.startsWith(`Situation ${i + 1}: `))} />
            {s.note && <p className="font-sans text-sm text-muted">“{s.note}”</p>}
            {s.facts.map((c, k) => (
              <div key={k} className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-end">
                <PickList id={`situation.${i}.${k}.fact`} label="Fact" value={c.fact}
                  choices={(usable.some((f) => f.id === c.fact) ? usable : [...usable, ...(factById.get(c.fact) ? [factById.get(c.fact)!] : [])]).map((f) => ({ value: f.id, label: f.label }))}
                  onChange={(v) => setSituation(i, { ...s, facts: s.facts.map((x, n) => (n === k ? { fact: v, value: firstValue(factById.get(v)) } : x)) })} readOnly={readOnly} offReason={off} />
                {valueField(`situation.${i}.${k}.value`, 'Value', factById.get(c.fact), c.value, (v) => setSituation(i, { ...s, facts: s.facts.map((x, n) => (n === k ? { ...x, value: v } : x)) }))}
                {!readOnly && <Button onClick={() => setSituation(i, { ...s, facts: s.facts.filter((_, n) => n !== k) })}>Remove the fact</Button>}
              </div>
            ))}
            <PickList id={`situation.${i}.cases`} label="Cases wanted" choices={casesChoices} value={String(s.cases)} onChange={(v) => setSituation(i, { ...s, cases: Number(v) })} readOnly={readOnly} offReason={off} />
            {!readOnly && (
              <div className="flex flex-wrap gap-2">
                <Button disabled={!usable.length} onClick={() => { const f = usable[0]!; setSituation(i, { ...s, facts: [...s.facts, { fact: f.id, value: firstValue(f) }] }); }}>Add a fact</Button>
                <Button onClick={() => setPart('situations', a.situations.filter((_, n) => n !== i))}>Remove the situation</Button>
              </div>
            )}
          </div>
        ))}
        {!readOnly && <div><Button look="main" disabled={!usable.length} onClick={() => setPart('situations', [...a.situations, { facts: [], cases: 3, note: '' }])}>Add a situation</Button></div>}
        <p className="font-sans text-base text-muted sm:text-sm">{a.situations.reduce((n, s) => n + s.cases, 0)} cases asked for across {a.situations.length} situations.</p>
      </FormGroup>
    </div>
  );

  // ── 6 Output
  const output = (
    <div data-sme-tab="output" className="flex min-w-0 flex-col gap-3">
      <Message kind="information" title="Built from fixed parts, not free text, so every part can be checked. Locked parts are always required." />
      {ctx.outputParts.map((p) => (
        <YesNo key={p.id} id={`output.${p.id}`} label={p.label} help={p.help} value={p.locked || Boolean(a.output[p.id])}
          onChange={(v) => setPart('output', { ...a.output, [p.id]: v })} readOnly={readOnly}
          offReason={p.locked ? 'Locked: always required.' : off} />
      ))}
    </div>
  );

  // ── 7 How it is scored
  const gradedPerStep = ctx.setup.steps.map((s) => ({ name: s.name, n: stepOf(a, s.name).rules.filter((r) => rulesByKey.get(r.ruleKey)?.graded).length }));
  const scored = (
    <div data-sme-tab="scored" className="flex min-w-0 flex-col gap-4">
      {task.scoring && <ScoringPanel scoring={task.scoring} />}
      <Table title="Rules graded per step" emptyText="No steps." note="Graded from the associated rules, by the same step results the outcome and process scores use."
        columns={[{ id: 'step', label: 'Step' }, { id: 'n', label: 'Graded rules', number: true }]}
        rows={gradedPerStep.map((g, i) => ({ id: `g-${i}`, values: { step: g.name, n: g.n } }))} />
    </div>
  );

  // ── 8 Provenance and submit
  const provenance = (
    <div data-sme-tab="submit" className="flex min-w-0 flex-col gap-4">
      {left.length > 0
        ? <div data-what-is-left><Message kind="warning" title="What is left before you can submit">
          {[...new Set(left.map((x) => x.where))].map((where) => (
            <div key={where}><p className="font-semibold">{where}</p><ul className="list-disc pl-5">{left.filter((x) => x.where === where).map((x) => <li key={x.text}>{x.text}</li>)}</ul></div>
          ))}
        </Message></div>
        : <div data-what-is-left><Message kind="information" title="Nothing is left on the tabs. Save, run the check and sign off." /></div>}
      <SaveProblemList problems={invalid.filter((text) => text.startsWith('Provenance: '))} />
      {(ctx.setup.documents ?? []).length > 0 && (
        <MultiChoice id="provenance.documents" label="Setup documents relied on" help="The project's documents from Setup that this task comes from. Cite at least one source: here, or in words below."
          choices={(ctx.setup.documents ?? []).map((d) => ({ value: d.id, label: d.name }))} value={a.provenance.documents ?? []}
          onChange={(v) => setPart('provenance', { ...a.provenance, documents: v })} readOnly={readOnly} offReason={off} />
      )}
      {text('provenance.sources', 'Sources used', a.provenance.sources, (v) => setPart('provenance', { ...a.provenance, sources: v }), { long: true, limit: 4000, help: (ctx.setup.documents ?? []).length ? 'Any other source, in words: a document not in Setup, a section, a person.' : 'Where this task comes from: the bank document, its section, or a person. At least one source is needed.' })}
      {text('provenance.reviewerNotes', 'Notes for the reviewer', a.provenance.reviewerNotes, (v) => setPart('provenance', { ...a.provenance, reviewerNotes: v }), { long: true, limit: 4000 })}
      {text('provenance.privateNotes', 'Private notes', a.provenance.privateNotes, (v) => setPart('provenance', { ...a.provenance, privateNotes: v }), { long: true, limit: 4000, help: 'Never shown to the agent.' })}
      <CheckAndSubmit taskId={task.id} revision={revision} readOnly={readOnly} unsaved={state === 'unsaved'} offline={Boolean(task.offline)} smeName={smeName}
        signOff={signOff} signedSheet={sheet} problems={problems} onCheck={check} declared={declared} onDeclare={setDeclared}
        confirmsWords="You confirm the library rules on each step, the tools and failure behaviour, the decision rights and reviews, the coverage and the output, as saved."
        onSigned={(s, r) => { setSignOff(s); setRevision(r); setProblems(null); }} onSheet={(s, r) => { setSheet(s); setRevision(r); setProblems(null); }} />
    </div>
  );

  let capture: ReturnType<typeof fromC1> | null = null;
  let refused: string | null = null;
  try {
    capture = definition && definition.fields.length && !task.screen.fit.length ? fromC1({ definition, template: task.screen.template, wording: task.screen.wording }) : null;
  } catch (e) { refused = e instanceof Error ? e.message : 'The screen definition could not be read.'; }
  const fields = refused || task.screen.fit.length ? (
    <Message kind="error" title="The template's fields could not be drawn.">{[refused, ...task.screen.fit].filter(Boolean).map((l) => <p key={l}>{l}</p>)}<p>Who can fix it: the Authoring Admin, on the template's Screens page.</p></Message>
  ) : capture ? (
    <div data-sme-tab="fields" className="flex min-w-0 flex-col gap-3">
      <ScreenRenderer {...capture} embedded entered={entries} errors={captureSaveErrors(invalid, capture.definition.fields)} zone="UTC" state={state} onTab={setFieldsTab}
        tab={fieldsTab ?? capture.definition.fields[0]?.tab}
        onEnter={(id, value) => { if (off) return; setEntries((e) => ({ ...e, [id]: value })); setState('unsaved'); setProblems(null); }}
        offReasons={off ? Object.fromEntries(capture.definition.fields.map((f) => [f.fieldId, off])) : undefined}
        onSave={save} onSubmit={submit} />
    </div>
  ) : null;
  const views: Record<string, ReactNode> = { assignment, fields, inputs, steps, rights, coverage, output, scored, submit: provenance };
  const marks: Record<string, TabItem['mark']> = {
    assignment: a.assignment.title && a.assignment.trigger && a.assignment.caseKinds.length ? 'complete' : 'untouched',
    inputs: a.inputs.inputContract && !environmentProblem(a, ctx) ? 'complete' : 'untouched',
    steps: left.some((p) => p.where === 'Steps and rules') ? 'untouched' : 'complete',
    // Reviews are required when the template names one (the API's check says the same).
    rights: !ctx.setup.reviews.length || a.reviews.some((r) => r.name.trim()) ? 'complete' : 'untouched',
    coverage: a.situations.length && a.situations.every((s) => s.facts.length) ? 'complete' : 'untouched',
    output: 'complete', scored: 'read_only', submit: submitted ? 'complete' : 'untouched',
    fields: capture && capture.fields.every((f) => !f.required || isAnswered(f, entries[f.id])) ? 'complete' : 'untouched',
  };
  const submitOffReason = readOnly ? off : state === 'unsaved' ? 'Save your changes first.' : !problems ? 'Run the check on the "Provenance and submit" tab first.'
    : problems.length ? 'Fix what the check found first.' : !declared ? 'Confirm the task holds no real customer, employer or confidential information.' : undefined;
  const current = tabsList.find((t) => t.id === tab) ?? tabsList[0]!;
  const bar = (place: 'top' | 'bottom') => (
    <SaveSubmit place={place} state={state} savedAt={savedAt ? new Date(savedAt).toLocaleString() : undefined} notReached={notReached} onSave={save} onSubmit={submit}
      submitWord="Submit" submitOffReason={submitOffReason} saveOffReason={readOnly ? off : undefined} submitWillDo={task.offline ? `Submits the task on ${smeName}'s behalf for approval.` : 'Submits the task for approval.'} />
  );
  const picked = panel?.kind === 'read' ? rulesByKey.get(panel.ruleKey) : null;
  const updating = panel?.kind === 'update' ? panel : null;
  const approved = updating ? rulesByKey.get(updating.ruleKey) : null;
  const savedText = updating ? ctx.savedRuleTexts?.find((x) => x.ruleKey === updating.ruleKey && x.version === updating.version)?.text : null;
  const matches = panel?.kind === 'pick' ? rulePickerMatches(ctx.library.rules, own.rules, search) : [];
  const pageSize = 50;
  const page = Math.min(rulePage, Math.max(0, Math.ceil(matches.length / pageSize) - 1));

  return (
    <section data-sme-authoring className="template-screen grid min-w-0 gap-4 pb-28 sm:pb-0">
      <h1 className="text-2xl font-semibold">{task.projectName}</h1>
      {task.offline && <p data-offline-mode className="font-sans text-base text-muted sm:text-sm">Offline mode: entered on {smeName}&apos;s behalf{task.sme?.email ? ` (${task.sme.email})` : ''}.</p>}
      {!ctx.setup.confirmed && <Message kind="warning" title="Project Setup is not confirmed yet. What it shows may still change." />}
      {(ctx.setupFlags ?? []).length > 0 && <div data-setup-flags><Message kind="warning" title="The PM or Admin corrected Project Setup since this task was saved.">
        <ul className="list-disc pl-5">{ctx.setupFlags!.map((f) => <li key={f.step}>{f.step}: {setupPartWords(f.parts)}</li>)}</ul>
        <p>Look at these steps on Steps and rules. Nothing in the task was changed for you.</p></Message></div>}
      {submitted && <Message kind="information" title={`Submitted${submitted.version ? ` (version ${submitted.version})` : ''}. It now waits for approval.`} />}
      {error && <Message kind="error" title={refuseMessageText(error) ? `The server could not finish this (${error.trim() || 'no detail'}). Your work is still on this screen; try again.` : error}><SaveProblemList problems={invalid} /></Message>}
      {bar('top')}
      <Tabs label="Task" tabs={tabsList.map((t) => ({ id: t.id, label: t.label, mark: marks[t.id] ?? 'untouched' }))} current={current.id} onSelect={setTab} line={current.line}>
        {views[current.id]}
      </Tabs>
      {bar('bottom')}
      {panel?.kind === 'pick' && (
        <SidePanel title={`Associate a library rule with “${step}”`} onClose={() => setPanel(null)}>
          <TextBox id="rule-search" label="Search the library" help="By rule id, title or words." value={search} onChange={(v) => { setSearch(v); setRulePage(0); }} />
          <div data-rule-search className="flex flex-col gap-2">
            {matches.slice(page * pageSize, (page + 1) * pageSize).map((r) => (
              <div key={r.ruleKey} className="flex flex-col gap-1 border-b border-line py-2">
                {ruleHead(r)}
                <div>{own.rules.some((link) => link.ruleKey === r.ruleKey)
                  ? <Button onClick={() => { const link = own.rules.find((x) => x.ruleKey === r.ruleKey)!; setPanel({ kind: 'update', step, ruleKey: r.ruleKey, version: link.version }); }}>Update to version {r.version}</Button>
                  : <Button look="main" onClick={() => { change((p) => associate(p, step, r)); setPanel(null); }}>Associate</Button>}</div>
              </div>
            ))}
            {matches.length > pageSize && <div className="flex flex-wrap items-center gap-2">
              <Button disabled={page === 0} onClick={() => setRulePage(page - 1)}>Previous page</Button>
              <span>Page {page + 1} of {Math.ceil(matches.length / pageSize)}</span>
              <Button disabled={(page + 1) * pageSize >= matches.length} onClick={() => setRulePage(page + 1)}>Next page</Button>
            </div>}
            {!matches.length && <p className="font-sans text-sm text-muted">No match.</p>}
          </div>
        </SidePanel>
      )}
      {updating && approved && (
        <SidePanel title={`Update ${updating.ruleKey} on “${updating.step}”`} onClose={() => setPanel(null)}>
          <FormGroup heading={`Saved version ${updating.version}`}><p>{savedText ?? 'The saved wording could not be found in the original library.'}</p></FormGroup>
          <FormGroup heading={`Approved version ${approved.version}`}><p>{approved.text}</p></FormGroup>
          <Button look="main" disabled={Boolean(off)} onClick={() => {
            change((p) => updateRuleVersion(p, updating.step, updating, approved));
            setPanel(null);
          }}>Confirm update to version {approved.version}</Button>
        </SidePanel>
      )}
      {picked && (
        <SidePanel title={picked.title} onClose={() => setPanel(null)}>
          <div data-rule-read className="flex flex-col gap-2 font-sans text-base sm:text-sm">
            <p className="font-mono text-sm text-muted">{picked.ruleKey} · version {picked.version} · {picked.graded ? KIND_WORDS[picked.kind ?? ''] : 'Not graded'}</p>
            <p>{picked.text}</p>
            {picked.source && <blockquote className="border-l-4 border-line pl-3">“{picked.source.quote}” · {picked.source.document}{picked.source.locator ? `, ${picked.source.locator}` : ''}</blockquote>}
            <p><strong>Applies when:</strong> {predicateText(picked.condition)}{picked.when ? ` AND ${predicateText(picked.when)}` : ''}</p>
            <p><strong>Met when:</strong> {picked.met ? predicateText(picked.met) : '—'}</p>
            {picked.judged && <p><strong>Judged part:</strong> {picked.judged}</p>}
          </div>
        </SidePanel>
      )}
      {panel?.kind === 'tool' && (
        <SidePanel title="Request a new tool" onClose={() => setPanel(null)}>
          <p className="font-sans text-base sm:text-sm">Say what the agent needs to do that no tool allows. The request goes to this project&apos;s PM or Admin. If they agree, Authoring sends it to Studio, where a new environment version is made. This task can&apos;t rely on the tool until that version exists.</p>
          <LongTextBox id="tool-need" label="What the agent needs" value={toolNeed} onChange={setToolNeed} limit={2000} />
          <div><Button look="main" disabled={toolNeed.trim().length < 5} onClick={requestTool}>Send the request</Button></div>
        </SidePanel>
      )}
      <FloatingHelp context={{ screen: 'Task', tab: current.label }} onAsk={ask}><p>{current.line}</p></FloatingHelp>
    </section>
  );
}
