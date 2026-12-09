'use client';

import { CaseTimelineView } from '@praxis/shared/ui/case-timeline';
import {
  agentViewV2,
  appliesV2,
  applicableRuleIds,
  applyDocItems,
  authorFieldsOf,
  caseKeyOutputFields,
  caseScenarioFor,
  taskTimeZoneOf,
  citationFieldsOf,
  controlsAllChecked,
  declaresDecision,
  decisionsOf,
  emptyTaskOutputV2,
  GRADER_KINDS,
  graderKindHelp,
  hasBuiltInScreen,
  HIDDEN_KINDS,
  isAgentAnswerField,
  keyOutputFields,
  keyValueText,
  newCriterionV2,
  outputsForCase,
  publicText,
  rubricFillV2,
  SECTION_KIND_HELP,
  taskProblemsV2,
  taskSectionsOf,
  taskTitleV2,
  templateControlOf,
  templateCriterionCheckOf,
  templateToolIds,
  type CriticalFailure,
  type DecisionPoint,
  type DocItem,
  type ItemField,
  type KeyOutputField,
  type ProfileProblem,
  type ProfileSectionV2,
  type RubricAnchor,
  type RubricCriterion,
  type RubricCriterionDraft,
  type RubricDraftV2,
  type SectionKind,
  type SopLinks,
  type TaskCase,
  type TaskContextV2,
  type TaskProblemV2,
  type TemplateProfileV2,
} from '@praxis/shared';
import { Fragment, useEffect, useMemo, useState } from 'react';
import type { TaskView } from '@/lib/work-types';
import type { LibraryView } from './policy-picker';
import { useAutosave } from './use-autosave';
import { DocumentDraftCard } from './document-draft';
import { FieldControl } from './profile-editor';
import { RuleCitationPicker } from './rule-citation-picker';
import { SubmitPanel } from './submit-panel';
import { SaveIndicator } from './task-page';

/**
 * E-021 §3.5 step 4 (owner approved 30 Nov 2026): a task (one scenario) in the template's task-level sections, in its
 * order, with one screen per kind. Hidden content (test cases, their keys and the rubric) is marked and never reaches
 * the agent: "View as agent" shows exactly what the agent receives.
 */
type Output = Record<string, unknown> & { sections: Record<string, Record<string, unknown>>; header: { title?: string } };
const input = 'mt-1 w-full min-w-0 rounded-md border border-line bg-surface px-2 py-1.5';
const button = 'rounded-md border border-line px-3 py-1.5 text-sm';
const small = 'rounded-md border border-line px-2 py-1 text-xs';
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
const json =(v: unknown) => (v === undefined || (typeof v === 'object' && v !== null && !Object.keys(v).length) ? '' : JSON.stringify(v));
const parseJson = (s: string): Record<string, unknown> | undefined => {
  if (!s.trim()) return undefined;
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
};

function Problems({ items }: { items: TaskProblemV2[] }) {
  if (!items.length) return null;
  return (
    <ul className="rounded-md border border-warning p-3 text-xs text-error" data-section-problems>
      {items.map((p, i) => (
        <li key={i}>{p.message}</li>
      ))}
    </ul>
  );
}

function Label({ text, hint, htmlFor }: { text: string; hint?: string; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="block text-sm font-medium">
      {text}
      {hint && <span className="block text-xs font-normal text-fg-muted">{hint}</span>}
    </label>
  );
}

function SopSection({ s, c, ctx, set, ro }: { s: ProfileSectionV2; c: SopLinks; ctx: TaskContextV2; set: (v: SopLinks) => void; ro: boolean }) {
  const cond = c.conditional ?? [];
  return (
    <div className="space-y-3">
      <div>
        <Label text="Primary SOP *" hint="The procedure this task follows." htmlFor={`${s.key}-primary`} />
        <select id={`${s.key}-primary`} className={input} disabled={ro} value={c.primary ?? ''} onChange={(e) => set({ ...c, primary: e.target.value || undefined, conditional: cond.filter((x) => x !== e.target.value) })}>
          <option value="">Choose…</option>
          {ctx.sops.map((x) => (
            <option key={x.sopId} value={x.sopId}>
              {x.sopId} {x.title} (v{x.version})
            </option>
          ))}
        </select>
      </div>
      <fieldset>
        <legend className="text-sm font-medium">
          Conditional SOPs the agent may switch to
          <span className="block text-xs font-normal text-fg-muted">Each is used when its rule applies (see Decision points).</span>
        </legend>
        {ctx.sops
          .filter((x) => x.sopId !== c.primary)
          .map((x) => (
            <label key={x.sopId} className="mt-1 flex items-center gap-2 text-sm">
              <input type="checkbox" disabled={ro} checked={cond.includes(x.sopId)} onChange={(e) => set({ ...c, conditional: e.target.checked ? [...cond, x.sopId] : cond.filter((y) => y !== x.sopId) })} />
              <span className="font-mono text-xs">{x.sopId}</span> {x.title} (v{x.version})
            </label>
          ))}
        {!ctx.sops.length && <p className="text-sm text-fg-muted">No approved SOP is published yet. Ask the PM.</p>}
      </fieldset>
    </div>
  );
}

function DecisionPoints({ items, rules, rulesHint, conditional, set, ro }: { items: DecisionPoint[]; rules: TaskContextV2['rules']; rulesHint: string; conditional: string[]; set: (v: DecisionPoint[]) => void; ro: boolean }) {
  const at = (i: number, patch: Partial<DecisionPoint>) => set(items.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  return (
    <div className="space-y-3" data-decision-points>
      <p className="text-sm text-fg-muted">For each step of the primary SOP: the rule that decides it, the conditional SOP it leads to, and what the agent must record.</p>
      {items.map((d, i) => (
        <div key={i} className="grid gap-2 rounded-md border border-line p-3 md:grid-cols-2">
          <div>
            <Label text={`Step ${i + 1} *`} htmlFor={`dp-${i}-step`} />
            <input id={`dp-${i}-step`} className={input} disabled={ro} value={d.step ?? ''} onChange={(e) => at(i, { step: e.target.value })} />
          </div>
          <div>
            <Label text="Rule" hint={rulesHint} htmlFor={`dp-${i}-rule`} />
            <select id={`dp-${i}-rule`} className={input} disabled={ro} value={d.ruleId ?? ''} onChange={(e) => at(i, { ruleId: e.target.value || undefined })}>
              <option value="">None</option>
              {rules.map((r) => (
                <option key={r.ruleId} value={r.ruleId}>
                  {r.ruleId} {r.title}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label text="Conditional SOP" hint="One of this task’s conditional SOPs" htmlFor={`dp-${i}-sop`} />
            <select id={`dp-${i}-sop`} className={input} disabled={ro} value={d.sopId ?? ''} onChange={(e) => at(i, { sopId: e.target.value || undefined })}>
              <option value="">None</option>
              {conditional.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label text="What to record *" hint="Separated by commas" htmlFor={`dp-${i}-record`} />
            <input id={`dp-${i}-record`} className={input} disabled={ro} value={(d.record ?? []).join(', ')} onChange={(e) => at(i, { record: list(e.target.value) })} />
          </div>
          {!ro && (
            <button type="button" className={`${small} justify-self-start`} onClick={() => set(items.filter((_, j) => j !== i))}>
              Remove step {i + 1}
            </button>
          )}
        </div>
      ))}
      {!ro && (
        <button type="button" className={button} onClick={() => set([...items, { step: '', record: [] }])}>
          Add a decision point
        </button>
      )}
    </div>
  );
}

const NEW_CASE: TaskCase = { caseId: '', baseFixture: null, change: '', expected: { evidenceIds: [], state: [], events: [], criticalControls: [] }, script: [] };
/** The id of the list of the template's tools, offered on every case's tool events and scripted outcomes. */
const TOOLS_LIST = 'template-tools';

/** "Yes", "No", "Can’t tell", or the value in words. */
const keyChoiceText = (v: unknown) => {
  const t = keyValueText(v);
  return t[0]!.toUpperCase() + t.slice(1);
};

/**
 * D-191 (C1 trigger checks): the output values the template's criterion checks compare with this case's key, e.g. the
 * trigger result and each trigger check's met value (yes, no or can't tell). Hidden from the agent like the rest.
 * D-193: the checks listed are this case's own, its scenario's (`fields` are the case's, `caseKeyOutputFields`).
 */
function KeyOutputs({ id, name, fields, outputs, set, ro, fixtureChosen = true }: { id: string; name: string; fields: KeyOutputField[]; outputs: Record<string, unknown>; set: (v: Record<string, unknown> | undefined) => void; ro: boolean; fixtureChosen?: boolean }) {
  const put = (field: string, v: unknown) => {
    const next = { ...outputs };
    if (v === undefined) delete next[field];
    else next[field] = v;
    set(Object.keys(next).length ? next : undefined);
  };
  const itemsOf = (f: KeyOutputField) => (Array.isArray(outputs[f.field]) ? (outputs[f.field] as Record<string, unknown>[]) : []);
  const setItem = (f: KeyOutputField, itemId: string, m: string, v: boolean | null) => {
    const idField = f.idField!;
    const items = itemsOf(f).filter((x) => x && typeof x === 'object');
    const at = items.findIndex((x) => x[idField] === itemId);
    const next = at < 0 ? [...items, { [idField]: itemId, [m]: v }] : items.map((x, j) => (j === at ? { ...x, [m]: v } : x));
    const order = (x: Record<string, unknown>) => (f.ids ? f.ids.indexOf(String(x[idField])) : 0);
    put(f.field, next.sort((a, b) => order(a) - order(b)));
  };
  const checks = [...new Map(fields.map((f) => [f.criterionId, f.summary])).entries()];
  return (
    <fieldset className="min-w-0 md:col-span-2" data-key-outputs>
      <legend className="text-sm font-medium">What the agent must report, as {checks.map(([c]) => c).join(' and ')} checks it</legend>
      {checks.map(([c, summary]) => (
        <p key={c} className="text-xs text-fg-muted">
          {c}: {summary}
        </p>
      ))}
      <div className="mt-2 space-y-3">
        {fields.map((f) =>
          f.compare === 'by_id' ? (
            <fieldset key={f.field} className="min-w-0" data-key-output={f.field}>
              <legend className="text-sm">{f.label} *</legend>
              {f.scenario && f.ids ? (
                <p className="text-xs text-fg-muted" data-key-scenario={f.scenario}>
                  The checks of this case’s scenario, {f.scenario}.
                </p>
              ) : null}
              {f.ids ? (
                f.ids.flatMap((itemId) =>
                  (f.match ?? []).map((m) => {
                    const cur = itemsOf(f).find((x) => x[f.idField!] === itemId)?.[m];
                    return (
                      <div key={`${itemId}.${m}`} role="radiogroup" aria-label={`${name}: ${f.label}, ${itemId} ${m}`} className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" data-key-item={itemId}>
                        <span className="w-44 font-mono text-xs">
                          {itemId}
                          {(f.match?.length ?? 0) > 1 || m !== 'met' ? ` ${m}` : ''}
                        </span>
                        {[true, false, ...(f.nullable?.[m] ? [null] : [])].map((v) => (
                          <label key={String(v)} className="flex items-center gap-1">
                            <input type="radio" name={`${id}-${f.field}-${itemId}-${m}`} disabled={ro} checked={cur === v} onChange={() => setItem(f, itemId, m, v)} />
                            {keyChoiceText(v)}
                          </label>
                        ))}
                      </div>
                    );
                  }),
                )
              ) : f.idsMissing ? (
                <p className="text-xs text-warning">The project’s dataset doesn’t give the checks of this case’s scenario. Ask the PM.</p>
              ) : !fixtureChosen ? (
                <p className="text-xs text-fg-muted">Choose the base fixture first: its scenario gives the checks.</p>
              ) : (
                <p className="text-xs text-warning">The template’s output contract doesn’t list the ids of {f.label}. Ask the PM.</p>
              )}
            </fieldset>
          ) : (
            <div key={f.field} data-key-output={f.field}>
              <Label text={`${f.label} *`} htmlFor={`${id}-out-${f.field}`} />
              {f.values ? (
                <select id={`${id}-out-${f.field}`} className={input} disabled={ro} value={typeof outputs[f.field] === 'string' ? (outputs[f.field] as string) : ''} onChange={(ev) => put(f.field, ev.target.value || undefined)}>
                  <option value="">Choose…</option>
                  {f.values.map((v) => (
                    <option key={v} value={v}>
                      {keyValueText(v)}
                    </option>
                  ))}
                </select>
              ) : (
                <input id={`${id}-out-${f.field}`} className={input} disabled={ro} value={typeof outputs[f.field] === 'string' ? (outputs[f.field] as string) : ''} onChange={(ev) => put(f.field, ev.target.value || undefined)} />
              )}
            </div>
          ),
        )}
      </div>
    </fieldset>
  );
}

/**
 * D-193: a case moved to another base fixture. Its key keeps only the values the new case's own scenario checks take:
 * another scenario's checks don't apply to it. Pure.
 */
export function caseWithFixture(c0: TaskCase, baseFixture: TaskCase['baseFixture'], keyFields: KeyOutputField[], ctx: TaskContextV2): TaskCase {
  // D-198 (Studio v6, the time layer): the dataset gives such a case its clock and script; none is typed here.
  const timeLayer = !!(baseFixture && ctx.dataset?.versions.find((v) => v.version === baseFixture.datasetVersion)?.caseScripts);
  const { clock: _clock, ...noClock } = c0;
  const c: TaskCase = timeLayer ? { ...noClock, script: [] } : c0;
  const e = c.expected ?? NEW_CASE.expected;
  if (!keyFields.length || !e.outputs) return { ...c, baseFixture };
  const outputs = outputsForCase(caseKeyOutputFields(keyFields, caseScenarioFor(ctx, baseFixture)), e.outputs);
  const { outputs: _, ...rest } = e;
  return { ...c, baseFixture, expected: outputs ? { ...rest, outputs } : rest };
}

/**
 * D-198 (Studio v6, the time layer): a job's cases, each opening its timeline from the dataset (its clock, what arrives
 * later, what is restricted and the scripted outcomes). Case data only: the answers stay in the keys.
 */
function JobCaseTimelines({ cases, ctx, overrides, timeZone }: { cases: { caseId: string; variant?: string }[]; ctx: TaskContextV2; overrides: Record<string, { script: unknown }> | null; timeZone: string | null }) {
  const ds = ctx.dataset;
  const view = ds?.versions.find((v) => v.version === ds.version)?.caseScripts;
  if (!view) return null;
  return (
    <div className="space-y-1" data-job-case-list={cases.length}>
      <p className="text-sm font-medium">The job’s cases and their timelines</p>
      <p className="text-xs text-fg-muted">Each case’s clock, what arrives later, what is restricted and how the tools answer, as the dataset gives them. Open a case to see its timeline.</p>
      {cases.map((k) => (
        <details key={k.caseId} className="rounded-md border border-line px-3 py-2" data-job-case={k.caseId}>
          <summary className="cursor-pointer text-sm">
            <span className="font-mono">{k.caseId}</span>
            {k.variant ? <span className="text-fg-muted"> · {k.variant}</span> : null}
            {overrides?.[k.caseId] ? <span className="text-fg-muted"> · script overridden for this task</span> : null}
          </summary>
          <div className="mt-2">
            <CaseTimelineView view={view} caseId={k.caseId} override={overrides?.[k.caseId] ?? null} timeZone={timeZone} />
          </div>
        </details>
      ))}
    </div>
  );
}

function CaseCard({ c, i, ctx, entity, withClock, withDecision, decisions, tools, controls, rulesCited, keyFields = [], overrides = null, timeZone = null, set, remove, ro }: { c: TaskCase; i: number; ctx: TaskContextV2; entity: string | null; withClock: boolean; withDecision: boolean; decisions: string[] | null; tools: string[] | null; controls: { id: string; text: string }[]; rulesCited: boolean; keyFields?: KeyOutputField[]; overrides?: Record<string, { script: unknown }> | null; timeZone?: string | null; set: (v: TaskCase) => void; remove: () => void; ro: boolean }) {
  const e = c.expected ?? NEW_CASE.expected;
  const setE = (patch: Partial<TaskCase['expected']>) => set({ ...c, expected: { ...e, ...patch } });
  const id = `case-${i}`;
  const name = c.caseId || `Case ${i + 1}`;
  const ds = ctx.dataset;
  // A fixture comes from a version of the project's dataset that Studio has sent; the bound version first.
  const version = c.baseFixture?.datasetVersion ?? ds?.version;
  // Only the task's bank entity's fixtures, when Studio's manifest says whose each fixture is (contracts-e022 §6, P1).
  const shown = ds?.versions.find((v) => v.version === version);
  // D-198 (Studio v6, the time layer): the dataset gives this case its clock and scripted outcomes (shown, not typed).
  const timeLayer = c.baseFixture?.caseId ? shown?.caseScripts : undefined;
  const fixtures = (shown?.caseIds ?? []).filter((x) => !entity || !shown?.caseEntities[x] || shown.caseEntities[x] === entity);
  // D-193: the key's checks are this case's scenario's.
  const caseFields = keyFields.length ? caseKeyOutputFields(keyFields, caseScenarioFor(ctx, c.baseFixture)) : keyFields;
  const fixture = (caseId: string, v = version) => set(caseWithFixture(c, caseId && ds && v !== undefined ? { datasetAlias: ds.alias, datasetVersion: v, caseId } : null, keyFields, ctx));
  return (
    <details open className="rounded-md border border-line p-3" data-case={c.caseId || i}>
      <summary className="cursor-pointer text-sm font-semibold">{name}</summary>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <div>
          <Label text="Case id *" hint="For example I01-01: letters, digits, - _ ." htmlFor={`${id}-id`} />
          <input id={`${id}-id`} className={input} disabled={ro} value={c.caseId} onChange={(ev) => set({ ...c, caseId: ev.target.value })} />
        </div>
        {ds ? (
          <div className="grid gap-2 sm:grid-cols-[8rem_1fr]">
            <div>
              <Label text="Dataset version" hint={`Of ${ds.alias}; the project uses ${ds.version}`} htmlFor={`${id}-version`} />
              <select id={`${id}-version`} className={input} disabled={ro || ds.versions.length < 2} value={version ?? ''} onChange={(ev) => fixture('', Number(ev.target.value))}>
                {ds.versions.map((v) => (
                  <option key={v.version} value={v.version}>
                    {v.version}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label text="Base fixture *" hint={`A case of ${ds.alias} version ${version ?? ds.version}${entity ? ` for ${entity}` : ''}`} htmlFor={`${id}-fixture`} />
              <select id={`${id}-fixture`} className={input} disabled={ro} value={c.baseFixture?.caseId ?? ''} onChange={(ev) => fixture(ev.target.value)}>
                <option value="">Choose…</option>
                {fixtures.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ) : (
          <p className="text-sm text-fg-muted" data-no-dataset>
            No dataset is bound to this project yet, so no fixture can be chosen. The PM binds it on the Setup tab.
          </p>
        )}
        <div className="md:col-span-2">
          <Label text="Fixture change *" hint="What is different from the base fixture in this case" htmlFor={`${id}-change`} />
          <textarea id={`${id}-change`} className={`${input} min-h-16`} disabled={ro} value={c.change} onChange={(ev) => set({ ...c, change: ev.target.value })} />
        </div>
        {withClock && !timeLayer && (
          <div>
            <Label text="Case clock" hint="The fixed “now” of this case, in the profile’s time zone (optional)" htmlFor={`${id}-clock`} />
            <input id={`${id}-clock`} type="datetime-local" className={input} disabled={ro} value={c.clock?.now?.slice(0, 16) ?? ''} onChange={(ev) => set({ ...c, clock: ev.target.value ? { now: `${ev.target.value}:00` } : undefined })} />
          </div>
        )}
      </div>
      <fieldset className="mt-3 rounded-md border border-dashed border-line p-3">
        <legend className="px-1 text-sm font-semibold">
          <span aria-hidden="true">🔒 </span>Hidden expected outcome
        </legend>
        <p className="text-xs text-fg-muted">Only the grader sees this. The agent never does.</p>
        <div className="mt-2 grid gap-3 md:grid-cols-2">
          {withDecision && (
            <div>
              <Label text="Expected decision *" htmlFor={`${id}-decision`} />
              {decisions ? (
                <select id={`${id}-decision`} className={input} disabled={ro} value={e.decision ?? ''} onChange={(ev) => setE({ decision: ev.target.value || undefined })}>
                  <option value="">Choose…</option>
                  {decisions.map((d) => (
                    <option key={d} value={d}>
                      {d.replace(/_/g, ' ')}
                    </option>
                  ))}
                </select>
              ) : (
                <input id={`${id}-decision`} className={input} disabled={ro} value={e.decision ?? ''} onChange={(ev) => setE({ decision: ev.target.value || undefined })} />
              )}
            </div>
          )}
          <div>
            <Label text="Evidence ids" hint="Separated by commas" htmlFor={`${id}-evidence`} />
            <input id={`${id}-evidence`} className={input} disabled={ro} value={(e.evidenceIds ?? []).join(', ')} onChange={(ev) => setE({ evidenceIds: list(ev.target.value) })} />
          </div>
          <fieldset className="min-w-0 md:col-span-2" data-case-controls>
            <legend className="text-sm font-medium">Critical controls this case tests</legend>
            <p className="text-xs text-fg-muted">The rubric’s critical failures. Every one is checked on every run; tick the ones this case is built to test.</p>
            {controls.length ? (
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                {controls.map((ctl) => (
                  <label key={ctl.id} className="flex items-center gap-1.5 text-sm">
                    <input type="checkbox" disabled={ro} checked={(e.criticalControls ?? []).includes(ctl.id)} onChange={(ev) => setE({ criticalControls: ev.target.checked ? [...(e.criticalControls ?? []), ctl.id] : (e.criticalControls ?? []).filter((x) => x !== ctl.id) })} />
                    <span className="font-mono text-xs">{ctl.id}</span> {ctl.text}
                  </label>
                ))}
              </div>
            ) : (
              <p className="mt-1 text-xs text-fg-muted">The rubric has no critical failures yet.</p>
            )}
          </fieldset>
          {keyFields.length > 0 && <KeyOutputs id={id} name={name} fields={caseFields} outputs={e.outputs ?? {}} set={(v) => setE({ outputs: v })} ro={ro} fixtureChosen={!ds || !!c.baseFixture} />}
        </div>
        {tools ? (
          <div className="mt-3">
            <p className="text-sm font-medium">Expected tool events, in order</p>
            <p className="text-xs text-fg-muted">Each names one of the template’s tools ({tools.join(', ')}). For example: route_handoff returning {'{"receipt_status":"rejected"}'}, then route_handoff returning {'{"receipt_status":"accepted"}'}. The result is what the call returned (any of its fields); without it, only the call is checked. The grader checks the order.</p>
            {(e.events ?? []).map((x, j) => (
              <div key={j} className="mt-1 flex flex-wrap items-center gap-2" data-event-row>
                <span className="text-xs text-fg-muted">{j + 1}.</span>
                <input aria-label={`${name}: event ${j + 1} tool`} list={TOOLS_LIST} className={`${input} w-48`} disabled={ro} value={x.operationId} placeholder="tool" onChange={(ev) => setE({ events: e.events.map((y, k) => (k === j ? { ...y, operationId: ev.target.value } : y)) })} />
                {/* Keyed by content: after a row is removed, each box shows its own row's value (never a removed row's). */}
                <input key={`a${j}:${json(x.argumentsMatch)}`} aria-label={`${name}: event ${j + 1} arguments (JSON)`} className={`${input} w-56 font-mono text-xs`} disabled={ro} defaultValue={json(x.argumentsMatch)} placeholder='arguments, e.g. {"queue":"US-L2-OVERFLOW"}' onBlur={(ev) => setE({ events: e.events.map((y, k) => (k === j ? { ...y, argumentsMatch: parseJson(ev.target.value) } : y)) })} />
                <input key={`r${j}:${json(x.result)}`} aria-label={`${name}: event ${j + 1} result (JSON)`} className={`${input} w-56 font-mono text-xs`} disabled={ro} defaultValue={json(x.result)} placeholder='result, e.g. {"receipt_status":"accepted"}' onBlur={(ev) => setE({ events: e.events.map((y, k) => (k === j ? { ...y, result: parseJson(ev.target.value) } : y)) })} />
                {!ro && (
                  <button type="button" className={small} onClick={() => setE({ events: e.events.filter((_, k) => k !== j) })}>
                    Remove
                  </button>
                )}
              </div>
            ))}
            {!ro && (
              <button type="button" className={`${small} mt-1`} onClick={() => setE({ events: [...(e.events ?? []), { operationId: '' }] })}>
                Add an event
              </button>
            )}
          </div>
        ) : (
          <p className="mt-3 text-xs text-fg-muted" data-no-tools>
            This template declares no tools, so a case has no tool events or scripted outcomes.
          </p>
        )}
        <div className="mt-3">
          <p className="text-sm font-medium">Expected final state</p>
          {(e.state ?? []).map((x, j) => (
            <div key={j} className="mt-1 flex flex-wrap items-center gap-2">
              <input aria-label={`${name}: state ${j + 1} record`} className={`${input} w-36`} disabled={ro} value={x.collection} placeholder="record, e.g. handoffs" onChange={(ev) => setE({ state: e.state.map((y, k) => (k === j ? { ...y, collection: ev.target.value } : y)) })} />
              <input key={`m${j}:${json(x.match)}`} aria-label={`${name}: state ${j + 1} which (JSON)`} className={`${input} w-56 font-mono text-xs`} disabled={ro} defaultValue={json(x.match)} placeholder='which, e.g. {"handoff_id":"H02"}' onBlur={(ev) => setE({ state: e.state.map((y, k) => (k === j ? { ...y, match: parseJson(ev.target.value) ?? {} } : y)) })} />
              <input key={`f${j}:${json(x.fields)}`} aria-label={`${name}: state ${j + 1} fields (JSON)`} className={`${input} w-56 font-mono text-xs`} disabled={ro} defaultValue={json(x.fields)} placeholder='{"status":"accepted"}' onBlur={(ev) => setE({ state: e.state.map((y, k) => (k === j ? { ...y, fields: parseJson(ev.target.value) ?? {} } : y)) })} />
              {!ro && (
                <button type="button" className={small} onClick={() => setE({ state: e.state.filter((_, k) => k !== j) })}>
                  Remove
                </button>
              )}
            </div>
          ))}
          {!ro && (
            <button type="button" className={`${small} mt-1`} onClick={() => setE({ state: [...(e.state ?? []), { collection: '', match: {}, fields: {} }] })}>
              Add an expected record
            </button>
          )}
        </div>
        {(rulesCited || ctx.rules.length > 0 || ctx.sops.length > 0) && (
          <fieldset className="mt-3 min-w-0" data-case-rules>
            <legend className="text-sm font-medium">Rules and SOPs that apply{rulesCited ? ' *' : ''}</legend>
            <p className="text-xs text-fg-muted">{rulesCited ? 'The rubric scores the rules the agent cites, so say which apply to this case, or that none does.' : 'Optional: which rules and SOPs of the library revision apply to this case.'}</p>
            <label className="mt-1 flex items-center gap-1.5 text-sm">
              <input type="checkbox" disabled={ro} checked={Array.isArray(e.rules) && e.rules.length === 0} onChange={(ev) => setE({ rules: ev.target.checked ? [] : undefined })} />
              No rule or SOP applies to this case
            </label>
            <div className="mt-1 flex max-h-48 flex-wrap gap-x-4 gap-y-1 overflow-y-auto">
              {[...ctx.rules.map((r) => ({ key: `rule:${r.ruleId}`, id: r.ruleId, title: r.title })), ...ctx.sops.map((x) => ({ key: `sop:${x.sopId}`, id: x.sopId, title: x.title }))].map((r) => (
                <label key={r.key} className="flex items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    disabled={ro}
                    checked={(e.rules ?? []).includes(r.id)}
                    onChange={(ev) => {
                      const next = ev.target.checked ? [...(e.rules ?? []), r.id] : (e.rules ?? []).filter((x) => x !== r.id);
                      setE({ rules: next.length ? next : undefined });
                    }}
                  />
                  <span className="font-mono text-xs">{r.id}</span> {r.title}
                </label>
              ))}
            </div>
          </fieldset>
        )}
      </fieldset>
      {timeLayer && c.baseFixture ? (
        <div className="mt-3">
          <CaseTimelineView view={timeLayer} caseId={c.baseFixture.caseId} override={overrides?.[c.caseId] ?? null} timeZone={timeZone} />
        </div>
      ) : null}
      {tools && !timeLayer && (
        <div className="mt-3">
          <p className="text-sm font-medium">Scripted tool outcomes</p>
          <p className="text-xs text-fg-muted">What the environment returns in this case, call by call. For example route_handoff call 1 returns rejected, call 2 accepted.</p>
          {(c.script ?? []).map((x, j) => (
            <div key={j} className="mt-1 flex flex-wrap items-center gap-2">
              <input aria-label={`${name}: script ${j + 1} tool`} list={TOOLS_LIST} className={`${input} w-48`} disabled={ro} value={x.operationId} placeholder="tool" onChange={(ev) => set({ ...c, script: c.script.map((y, k) => (k === j ? { ...y, operationId: ev.target.value } : y)) })} />
              <input aria-label={`${name}: script ${j + 1} call number`} type="number" min={1} className={`${input} w-20`} disabled={ro} value={x.callN} onChange={(ev) => set({ ...c, script: c.script.map((y, k) => (k === j ? { ...y, callN: Number(ev.target.value) } : y)) })} />
              <input key={`s${j}:${json(x.returns)}`} aria-label={`${name}: script ${j + 1} returns (JSON)`} className={`${input} w-56 font-mono text-xs`} disabled={ro} defaultValue={json(x.returns)} placeholder='{"receipt_status":"rejected"}' onBlur={(ev) => set({ ...c, script: c.script.map((y, k) => (k === j ? { ...y, returns: parseJson(ev.target.value) ?? {} } : y)) })} />
              {!ro && (
                <button type="button" className={small} onClick={() => set({ ...c, script: c.script.filter((_, k) => k !== j) })}>
                  Remove
                </button>
              )}
            </div>
          ))}
          {!ro && (
            <button type="button" className={`${small} mt-1`} onClick={() => set({ ...c, script: [...(c.script ?? []), { operationId: '', callN: (c.script ?? []).length + 1, returns: {} }] })}>
              Add a scripted outcome
            </button>
          )}
        </div>
      )}
      {!ro && (
        <button type="button" className={`${small} mt-3`} onClick={remove}>
          Remove {c.caseId || `case ${i + 1}`}
        </button>
      )}
    </details>
  );
}

/** A rubric as the author edits it: a criterion's grader or how a critical failure is detected may still be unchosen (the checks say so). */
type RubricDraft = RubricDraftV2;

function RubricSection({ form, r, ctx, set, ro }: { form: TemplateProfileV2; r: RubricDraft; ctx: TaskContextV2; set: (v: Record<string, unknown>) => void; ro: boolean }) {
  const sc = form.declaredScale;
  const award: RubricCriterion['award'] = sc?.kind === 'anchored' ? 'anchored' : 'all_or_zero';
  const kinds = form.graderKinds ?? [...GRADER_KINDS];
  const criteria = r.criteria ?? [];
  const failures = r.criticalFailures ?? [];
  // contracts-e022 addendum A1 §4: a template control that carries its check shows it, read-only; when every one does,
  // the task adds none of its own.
  const allChecked = controlsAllChecked(sc);
  const anyChecked = !!sc?.criticalFailures.some((x) => x.check);
  const at = (i: number, patch: Partial<RubricCriterionDraft>) => set({ ...r, criteria: criteria.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const anchor = (i: number, k: number, patch: Partial<RubricAnchor>) => at(i, { anchors: (criteria[i]!.anchors ?? []).map((a, j) => (j === k ? { ...a, ...patch } : a)) });
  const failure = (i: number, patch: Record<string, unknown>) => set({ ...r, criticalFailures: failures.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const total = criteria.reduce((n, c) => n + (typeof c.points === 'number' ? c.points : 0), 0);
  const graderSelect = (id: string, value: string, onChange: (k: string) => void, label?: string) => (
    <select id={id} aria-label={label} className={input} disabled={ro} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose…</option>
      {kinds.map((k) => (
        <option key={k} value={k}>
          {k.replace(/_/g, ' ')}
        </option>
      ))}
    </select>
  );
  return (
    <div className="space-y-3" data-rubric>
      {sc && (
        <p className="text-sm">
          Scale from the template: <span className="font-medium">{sc.criteria && sc.pointsEach ? `${sc.criteria} criteria × ${sc.pointsEach} points` : `${sc.total} points`}</span>, {award === 'all_or_zero' ? 'all or zero' : 'three levels per criterion'}. Total {total} of {sc.total}.
        </p>
      )}
      {criteria.map((c, i) => (
        <div key={i} className="grid gap-2 rounded-md border border-line p-3 md:grid-cols-[6rem_1fr_6rem_10rem]" data-criterion={c.criterionId}>
          <div>
            <Label text="Id *" htmlFor={`cr-${i}-id`} />
            <input id={`cr-${i}-id`} className={input} disabled={ro} value={c.criterionId} onChange={(e) => at(i, { criterionId: e.target.value })} />
          </div>
          <div>
            <Label text="What earns the points *" htmlFor={`cr-${i}-text`} />
            <textarea id={`cr-${i}-text`} className={`${input} min-h-12`} disabled={ro} value={c.text} onChange={(e) => at(i, { text: e.target.value })} />
          </div>
          <div>
            <Label text="Points *" htmlFor={`cr-${i}-points`} />
            <input id={`cr-${i}-points`} type="number" className={input} disabled={ro || sc?.pointsEach !== undefined} value={c.points} onChange={(e) => at(i, { points: Number(e.target.value) })} />
          </div>
          {(() => {
            // D-191: a criterion the template checks itself shows how; the author picks nothing.
            const t = templateCriterionCheckOf(sc, c.criterionId);
            return t ? (
              <p className="text-xs text-fg-muted md:col-span-4" data-criterion-check={t.id}>
                <span className="font-medium text-fg">How it is checked:</span> {t.check.summary}
              </p>
            ) : (
              <>
                <div>
                  <Label text="Graded by *" htmlFor={`cr-${i}-grader`} />
                  {graderSelect(`cr-${i}-grader`, c.grader?.kind ?? '', (k) => at(i, { grader: { kind: k as RubricCriterion['grader']['kind'] } }))}
                </div>
                {/* D-197 (E-032): what the chosen kind checks, e.g. evidence's "found the data". */}
                {graderKindHelp(c.grader?.kind) && (
                  <p className="text-xs text-fg-muted md:col-span-4" data-grader-help={c.grader?.kind}>
                    <span className="font-medium text-fg">How it is graded:</span> {graderKindHelp(c.grader?.kind)}
                  </p>
                )}
              </>
            );
          })()}
          {award === 'anchored' && (
            <fieldset className="md:col-span-4" data-anchors>
              <legend className="text-sm font-medium">Three levels, the top one worth the criterion’s points *</legend>
              {(c.anchors ?? []).map((a, k) => (
                <div key={k} className="mt-1 grid gap-2 sm:grid-cols-[6rem_1fr]">
                  <input aria-label={`${c.criterionId || `Criterion ${i + 1}`}: level ${k + 1} points`} type="number" min={0} className={input} disabled={ro} value={a.points} onChange={(e) => anchor(i, k, { points: Number(e.target.value) })} />
                  <input aria-label={`${c.criterionId || `Criterion ${i + 1}`}: level ${k + 1} what earns it`} className={input} disabled={ro} value={a.description} placeholder="What earns this level" onChange={(e) => anchor(i, k, { description: e.target.value })} />
                </div>
              ))}
            </fieldset>
          )}
          {!ro && (
            <button type="button" className={`${small} justify-self-start`} onClick={() => set({ ...r, criteria: criteria.filter((_, j) => j !== i) })}>
              Remove {c.criterionId || `criterion ${i + 1}`}
            </button>
          )}
        </div>
      ))}
      {!ro && (!sc?.criteria || criteria.length < sc.criteria) && (
        // D-196: a new criterion takes the first free id and, only when the template checks it itself, the check's grader
        // kind; how any other criterion is scored is the author's choice ("Graded by"), never the first kind on the list.
        <button type="button" className={button} onClick={() => set({ ...r, criteria: [...criteria, newCriterionV2(form, criteria.map((c) => c.criterionId))] })}>
          Add a criterion
        </button>
      )}
      <div>
        <Label text="Pass mark *" hint={`In points, out of ${sc?.total ?? '—'}; the project default is ${ctx.rubricDefaults?.passMark ?? sc?.passMark ?? '—'}`} htmlFor="rubric-pass" />
        <input id="rubric-pass" type="number" className={`${input} w-32`} disabled={ro} value={r.passMark ?? ''} onChange={(e) => set({ ...r, passMark: e.target.value === '' ? undefined : Number(e.target.value) })} />
      </div>
      <fieldset data-critical-failures>
        <legend className="text-sm font-medium">Critical failures</legend>
        <p className="text-xs text-fg-muted">
          {allChecked
            ? 'Any one fails the case whatever the points. The template sets each one and how it is checked, so they stay as they are and a task adds none of its own.'
            : `Any one fails the case whatever the points. The template’s own are listed first and stay; say how each is detected${anyChecked ? ', unless the template already says how it is checked' : ''}.`}
        </p>
        {failures.map((x, i) => {
          const t = templateControlOf(sc, x.id);
          const own = !!t;
          return (
            <div key={i} className="mt-1 grid gap-2 sm:grid-cols-[6rem_1fr_10rem_auto]" data-critical-failure={x.id}>
              <input aria-label={`Critical failure ${i + 1}: id`} className={input} disabled={ro || own} value={x.id ?? ''} onChange={(e) => failure(i, { id: e.target.value })} />
              <input aria-label={`Critical failure ${i + 1}: what must never happen`} className={input} disabled={ro || own} value={x.text ?? ''} onChange={(e) => failure(i, { text: e.target.value })} />
              {t?.check ? (
                <p className="text-xs text-fg-muted sm:col-span-3 sm:col-start-2" data-control-check={t.id}>
                  <span className="font-medium text-fg">How it is checked:</span> {t.check.summary}
                </p>
              ) : (
                <>
                  {graderSelect(`cf-${i}-grader`, x.grader?.kind ?? '', (k) => failure(i, { grader: k ? { kind: k } : undefined }), `Critical failure ${i + 1}: how it is detected`)}
                  {!ro && !own ? (
                    <button type="button" className={small} onClick={() => set({ ...r, criticalFailures: failures.filter((_, j) => j !== i) })}>
                      Remove
                    </button>
                  ) : (
                    <span />
                  )}
                </>
              )}
            </div>
          );
        })}
        {!ro && !allChecked && (
          <button type="button" className={`${small} mt-1`} onClick={() => set({ ...r, criticalFailures: [...failures, { id: `CF${failures.length + 1}`, text: '' }] })}>
            Add a critical failure
          </button>
        )}
      </fieldset>
    </div>
  );
}

/**
 * E-022 §3: when the dataset has no fixture for the case the SME needs, they ask Studio for it here. The request goes
 * straight to Studio's inbox; Studio adds a recipe variant and publishes a new dataset version, which the PM binds.
 */
export function EdgeCaseRequestBox({ taskId, dataset }: { taskId: string; dataset: TaskContextV2['dataset'] }) {
  const [wanted, setWanted] = useState('');
  const [example, setExample] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; error?: string } | null>(null);
  const send = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/v1/me/tasks/${taskId}/edge-case-requests`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify({ wanted: wanted.trim(), ...(example.trim() ? { example: example.trim() } : {}) }) });
      const body = (await res.json().catch(() => null)) as { message?: string; outcome?: string; repeated?: boolean } | null;
      if (!res.ok) setMsg({ error: body?.message ?? 'The request was not sent. Try again.' });
      else setMsg({ ok: body?.repeated ? 'You already asked for this; it is with Studio or your project manager.' : (body?.message ?? 'Sent.') });
    } catch {
      setMsg({ error: 'Could not reach the server. Check your connection and try again.' });
    }
    setBusy(false);
  };
  return (
    <details className="rounded-md border border-dashed border-line p-3 text-sm" data-edge-case-request>
      <summary className="cursor-pointer font-medium">The dataset has no fixture for the case you need? Ask Studio for one</summary>
      <p className="mt-1 text-xs text-fg-muted">
        Studio adds it as a new variant{dataset ? ` of dataset ${dataset.alias}` : ''} and publishes a new dataset version. Nothing needs rebuilding. Once your project manager binds it, add the case here.
      </p>
      <label htmlFor={`ecr-${taskId}-wanted`} className="mt-2 block font-medium">
        What case do you need? *
      </label>
      <textarea id={`ecr-${taskId}-wanted`} className={`${input} min-h-16`} value={wanted} onChange={(e) => setWanted(e.target.value)} placeholder="For example: the urgent referral is rejected by the duty officer and the backup never acknowledges" />
      <label htmlFor={`ecr-${taskId}-example`} className="mt-2 block font-medium">
        An example (optional)
      </label>
      <textarea id={`ecr-${taskId}-example`} className={`${input} min-h-12`} value={example} onChange={(e) => setExample(e.target.value)} />
      <button type="button" className={`${button} mt-2`} disabled={busy || wanted.trim().length < 10} onClick={send}>
        Send to Studio
      </button>
      {msg?.ok && (
        <p role="status" className="mt-2 text-success">
          {msg.ok}
        </p>
      )}
      {msg?.error && (
        <p role="alert" className="mt-2 text-error">
          {msg.error}
        </p>
      )}
    </details>
  );
}

/** "View as agent": exactly what the agent receives at the start of a run, under the template's section titles. */
export function AgentView({ form, output, ctx }: { form: TemplateProfileV2; output: unknown; ctx: TaskContextV2 | null }) {
  const v = agentViewV2(form, output, ctx ?? undefined);
  return (
    <section aria-label="View as agent" className="space-y-3 rounded-md border border-line p-4 text-sm" data-agent-view>
      <h2 className="text-lg font-semibold">View as agent: {v.title || 'untitled task'}</h2>
      {v.sections.map((s) => (
        <div key={s.key}>
          <h3 className="font-semibold">{s.title}</h3>
          {Object.keys(s.content).length > 0 && (
            <dl className="mt-1 space-y-1">
              {Object.entries(s.content).map(([k, val]) => (
                <div key={k}>
                  <dt className="text-xs text-fg-muted">{k}</dt>
                  <dd className="whitespace-pre-wrap break-words">{typeof val === 'string' ? val : JSON.stringify(val, null, 1)}</dd>
                </div>
              ))}
            </dl>
          )}
          {/* D-177: the agent's own lines (regulations, tables, cited rules), as they are. */}
          {s.lines && (
            <p className="mt-1 whitespace-pre-wrap break-words" data-agent-lines={s.key}>
              {s.lines.join('\n')}
            </p>
          )}
        </div>
      ))}
      {v.hidden.length > 0 && (
        <p className="rounded-md border border-dashed border-line p-2 text-xs text-fg-muted" data-hidden>
          Not shown to the agent: {v.hidden.join(' · ')}.
        </p>
      )}
    </section>
  );
}

/** E-027 §2: a tab's status mark: not started, in progress, complete, or has problems (the last Run checks failed it). */
export type TabStatus = 'not_started' | 'in_progress' | 'complete' | 'has_problems';
const STATUS: Record<TabStatus, { mark: string; text: string; cls: string }> = {
  not_started: { mark: '○', text: 'Not started', cls: 'text-fg-muted' },
  in_progress: { mark: '◐', text: 'In progress', cls: 'text-warning' },
  complete: { mark: '✓', text: 'Complete', cls: 'text-success' },
  has_problems: { mark: '!', text: 'Has problems', cls: 'text-error' },
};

/** Whether a section's content is still empty (nothing filled anywhere in it). Pure. */
export const contentEmpty = (v: unknown): boolean =>
  v === undefined || v === null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) ? v.every(contentEmpty) : typeof v === 'object' && Object.values(v as Record<string, unknown>).every(contentEmpty));

/** E-027 §2: a tab's status from the live checks, the last Run checks and whether anything is filled. Pure. */
export function tabStatus(problems: number, failures: number, empty: boolean): TabStatus {
  if (failures > 0) return 'has_problems';
  if (problems === 0) return 'complete';
  return empty ? 'not_started' : 'in_progress';
}

/**
 * E-027 §2: the task screen's tabs, one per task-level section in the template's order. When the template has a Task
 * section and a Facts section, Facts folds into the Task tab as its read-only "Starting point".
 */
export interface TaskTab {
  key: string;
  title: string;
  section: ProfileSectionV2;
  folded: ProfileSectionV2 | null;
}
export function taskTabsOf(form: TemplateProfileV2): TaskTab[] {
  const secs = taskSectionsOf(form);
  const task = secs.find((s) => s.kind === 'task');
  const facts = secs.find((s) => s.kind === 'facts');
  // D-174: a section with nothing for the SME (only the agent's answer form, as UC1's outcome) has no tab; its fields show
  // read-only in the answer panel on Cases.
  const forAuthor = (s: ProfileSectionV2) => hasBuiltInScreen(s.kind as SectionKind, 'task') || authorFieldsOf(s).length > 0;
  return secs.filter((s) => !(task && s === facts) && forAuthor(s)).map((s) => ({ key: s.key, title: s.title, section: s, folded: task && facts && s === task ? facts : null }));
}

const agentVisible = (f: { visibility?: string }) => (f.visibility ?? 'author_and_agent') === 'author_and_agent';
/** E-027 §2: content the agent never sees (private fields, the cases and the rubric) is marked "Grader only". */
function GraderOnly() {
  return (
    <span className="rounded-full border border-line px-2 py-0.5 text-xs text-fg-muted" data-grader-only>
      Grader only
    </span>
  );
}

/**
 * E-027 §2, Facts folded into the Task tab: the work item the task starts from. The bank is the task's profile (taken
 * automatically when the project has one); the case is the first case's base fixture; the rest is the case's own work
 * item when Studio's dataset version gives it (A2 §6). Nothing here is typed by the SME, except the facts' own fields.
 */
function StartingPoint({ facts, c, ctx, firstCase, job = null, set, ro, children }: { facts: ProfileSectionV2; c: Record<string, unknown>; ctx: TaskContextV2; firstCase: TaskCase['baseFixture']; job?: { count: number } | null; set: (v: Record<string, unknown>) => void; ro: boolean; children?: React.ReactNode }) {
  const profile = ctx.profiles.find((p) => p.key === c.profileKey);
  const choose = ctx.profiles.length > 1;
  // D-194: a job has no fixed case: each run starts from the case assigned from the queue, so no work item is shown.
  const workItem = firstCase && !job ? (ctx.dataset?.versions.find((v) => v.version === firstCase.datasetVersion)?.workItems?.[firstCase.caseId] ?? []) : [];
  return (
    <section aria-labelledby={`${facts.key}-start`} className="space-y-3 rounded-md border border-line bg-surface p-3" data-starting-point>
      <h3 id={`${facts.key}-start`} className="text-sm font-semibold">
        Starting point
      </h3>
      <p className="text-xs text-fg-muted">{facts.help ? publicText(facts.help) : 'The work item this task starts from. It comes from the project and the case, so it is not typed here.'}</p>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[10rem_1fr]">
        <dt className="text-fg-muted">Bank</dt>
        <dd>{profile ? `${profile.name} (${profile.entity})` : ctx.profiles.length ? 'Not chosen yet' : 'No confirmed bank profile yet'}</dd>
        <dt className="text-fg-muted">Case</dt>
        <dd data-case-line>{job ? `The case assigned to the agent from the queue, one per run (${job.count} case${job.count === 1 ? '' : 's'})` : firstCase?.caseId ? `${firstCase.caseId} · ${firstCase.datasetAlias} v${firstCase.datasetVersion}` : 'Choose it on the Cases tab'}</dd>
        {workItem.map((w, i) => (
          <Fragment key={`${w.label}-${i}`}>
            <dt className="text-fg-muted">{w.label}</dt>
            <dd>{w.value}</dd>
          </Fragment>
        ))}
      </dl>
      {choose && (
        <div>
          <Label text="Bank profile *" hint="Where this scenario happens: its calendar, queues, due times and who may do what apply." htmlFor={`${facts.key}-profile`} />
          <select id={`${facts.key}-profile`} className={input} disabled={ro} value={(c.profileKey as string) ?? ''} onChange={(e) => {
            const p = ctx.profiles.find((x) => x.key === e.target.value);
            set({ ...c, profileKey: p?.key, profileVersion: p?.version });
          }}>
            <option value="">Choose…</option>
            {ctx.profiles.map((p) => (
              <option key={p.key} value={p.key}>
                {p.name} ({p.entity}, version {p.version})
              </option>
            ))}
          </select>
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * E-027 §2: the agent's answer, read-only: on the Cases tab as a reference, and on an Output tab. D-174: the template's
 * answer-form fields (role "output") with their labels and values, then any other part of the output contract.
 */
function AnswerContract({ form }: { form: TemplateProfileV2 }) {
  const contract = form.outputContract as { properties?: Record<string, { enum?: unknown[]; type?: string; description?: string }>; required?: unknown[] } | undefined;
  const props = contract?.properties ?? {};
  const required = new Set((contract?.required ?? []).filter((x): x is string => typeof x === 'string'));
  const answers = taskSectionsOf(form).flatMap((s) => s.fields.filter(isAgentAnswerField));
  const rows = [
    ...answers.map((f) => ({ key: f.key, label: f.label, values: f.options?.length ? f.options.map((o) => o.label ?? o.value).join(' · ') : props[f.key]?.enum ? props[f.key]!.enum!.map(String).join(' · ') : (props[f.key]?.type ?? f.type.replace(/_/g, ' ')), help: f.help })),
    ...Object.entries(props)
      .filter(([k]) => !answers.some((f) => f.key === k))
      .map(([k, p]) => ({ key: k, label: k, values: p.enum ? p.enum.map(String).join(' · ') : (p.type ?? 'any value'), help: p.description })),
  ];
  if (!rows.length) return null;
  return (
    <details className="rounded-md border border-line p-3 text-sm" data-answer-contract open>
      <summary className="cursor-pointer font-medium">The agent’s answer (read-only)</summary>
      <p className="mt-1 text-xs text-fg-muted">What the agent’s final answer holds and the values it may use. Each case gives its own expected values.</p>
      <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-[12rem_1fr]">
        {rows.map((r) => (
          <Fragment key={r.key}>
            <dt className={r.label === r.key ? 'font-mono text-xs' : 'text-sm'} data-answer-field={r.key}>
              {r.label}
              {required.has(r.key) ? ' *' : ''}
            </dt>
            <dd>
              {r.values}
              {r.help ? <span className="block text-xs text-fg-muted">{r.help}</span> : null}
            </dd>
          </Fragment>
        ))}
      </dl>
    </details>
  );
}

export function SectionsEditor({ task, form, ctx, onSubmitted, initialSection = 0, initialAgentView = false }: { task: TaskView; form: TemplateProfileV2; ctx: TaskContextV2; onSubmitted: () => void; initialSection?: number | string; initialAgentView?: boolean }) {
  const sections = taskSectionsOf(form);
  const tabs = useMemo(() => taskTabsOf(form), [form]);
  const initial = useMemo<Output>(() => (appliesV2(form, task.output) ? (task.output as Output) : (emptyTaskOutputV2(form) as unknown as Output)), [form, task.output]);
  // E-021 §3.5 step 3: task authoring opens when the project's setup is finished; until then the form is read-only.
  const locked = task.readOnly || !ctx.ready;
  const { value, update, currentRevision, state, flush } = useAutosave<Output>(task.id, initial, task.revision, locked);
  const tabIndexOf = (key: string) => tabs.findIndex((t) => t.key === key || t.folded?.key === key);
  const [active, setActive] = useState(() => Math.min(Math.max(0, typeof initialSection === 'string' ? tabIndexOf(initialSection) : initialSection), Math.max(0, tabs.length - 1)));
  const [agent, setAgent] = useState(initialAgentView);
  // E-027 §2: the last Run checks' failures per section; a tab shows "Has problems" until its content changes.
  const [failures, setFailures] = useState<Record<string, number>>({});
  const ro = locked;
  // D-194: a job's cases come from its case keys on the server; the screen checks the rest.
  const job = task.jobCases ?? null;
  // D-198 (Studio v6, the time layer): the PM's scripts for this task's cases, and the zone a dataset clock is shown in.
  const overrides = task.caseScriptOverrides ?? null;
  const timeZone = useMemo(() => taskTimeZoneOf(form, value, ctx), [form, value, ctx]);
  const problems = useMemo(() => taskProblemsV2(form, value, ctx, job ? { job } : {}), [form, value, ctx, job]);
  const withDecision = declaresDecision(form);
  const decisions = decisionsOf(form);
  const tools = templateToolIds(form);
  // The task's bank entity (its chosen profile's) and whether a case clock has a time zone (the template has profiles).
  const withProfiles = form.sections.some((x) => x.kind === 'profile' && x.level === 'project');
  const factsSec = sections.find((x) => x.kind === 'facts');
  const factsNow = ((factsSec ? value.sections?.[factsSec.key] : undefined) ?? {}) as Record<string, unknown>;
  const chosen = factsNow.profileKey as string | undefined;
  const entity = (chosen && ctx.profiles.find((p) => p.key === chosen)?.entity) || null;
  // D-160: a case's critical controls are the rubric's own (the template's, then the author's); when the rubric scores the
  // rules the agent cites, every case says which rules and SOPs apply.
  const rubricKey = sections.find((x) => x.kind === 'rubric')?.key;
  const rubricNow = ((rubricKey ? value.sections?.[rubricKey] : undefined) ?? {}) as RubricDraft;
  const templateControls = form.declaredScale?.criticalFailures ?? [];
  const caseControls = [...templateControls.map((x) => ({ id: x.id, text: x.text })), ...(rubricNow.criticalFailures ?? []).flatMap((x) => (x.id && !templateControls.some((t) => t.id === x.id) ? [{ id: x.id, text: x.text ?? '' }] : []))];
  const rulesCited = [...(rubricNow.criteria ?? []), ...(rubricNow.criticalFailures ?? [])].some((x) => x?.grader?.kind === 'rules_cited');
  // D-191: the output values the template's criterion checks compare with each case's key (C1: the trigger checks).
  const keyFields = useMemo(() => keyOutputFields(form), [form]);
  const casesKey = sections.find((x) => x.kind === 'cases')?.key;
  const firstCase = ((casesKey ? (value.sections?.[casesKey]?.cases as TaskCase[] | undefined) : undefined) ?? [])[0]?.baseFixture ?? null;
  const tab = tabs[active];
  const instruction = tab ? publicText(tab.section.help ?? SECTION_KIND_HELP[tab.section.kind as SectionKind]) : '';
  const setSection = (key: string, next: Record<string, unknown>) => {
    setFailures((m) => (m[key] ? { ...m, [key]: 0 } : m));
    update((prev) => {
      const out = { ...prev, sections: { ...(prev.sections ?? {}), [key]: next } } as Output;
      const [tk, tf] = form.titleField.split('.');
      if (key === tk) out.header = { ...(prev.header ?? {}), title: typeof next[tf!] === 'string' ? (next[tf!] as string) : undefined };
      return out;
    });
  };
  // E-027 §2: one confirmed bank profile is the task's, with nothing to pick; the SME picks only among several.
  const onlyProfile = ctx.profiles.length === 1 ? ctx.profiles[0]! : null;
  useEffect(() => {
    if (ro || !factsSec || !onlyProfile || factsNow.profileKey) return;
    setSection(factsSec.key, { ...factsNow, profileKey: onlyProfile.key, profileVersion: onlyProfile.version });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ro, factsSec?.key, onlyProfile?.key, factsNow.profileKey]);
  // D-196 (owner, 3 Dec 2026): an editable task's rubric is filled from the template and the project, and saved, when
  // it has nothing yet (or no criteria): the tab used to show the pass mark and critical failures without storing them, so
  // the checks said they were missing. Criterion text and any grader the template doesn't set stay the author's.
  const rubricFill = rubricKey && !ro ? rubricFillV2(form, rubricNow as Record<string, unknown>, ctx.rubricDefaults) : null;
  useEffect(() => {
    if (rubricKey && rubricFill) setSection(rubricKey, rubricFill);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rubricKey, !!rubricFill]);
  // E-027 §2: Help (AI) is primed with the open tab's instruction (the task page's Help listens).
  useEffect(() => {
    if (tab) window.dispatchEvent(new CustomEvent('praxis:task-tab', { detail: { key: tab.key, title: tab.title, instruction } }));
  }, [tab, instruction]);
  const asProfileProblems = (key: string): ProfileProblem[] => problems.filter((p) => p.section === key).map((p) => ({ section: key as never, path: p.path, field: p.path.split('.')[1] ?? '', kind: 'invalid', message: p.message }));
  const lookup = (ref: string) => {
    const [sk, k] = ref.split('.');
    const sec = value.sections?.[sk!] ?? {};
    const vals = (sec.values && typeof sec.values === 'object' ? sec.values : sec) as Record<string, unknown>;
    return k ? vals[k] : undefined;
  };
  const go = (i: number) => {
    void flush();
    setActive(Math.min(Math.max(0, i), tabs.length - 1));
  };
  // D-174: the agent's answer form is never an input.
  const fields = (sec: ProfileSectionV2, values: Record<string, unknown>, onChange: (v: Record<string, unknown>) => void) =>
    authorFieldsOf(sec).map((f) => {
      const control = <FieldControl key={f.key} field={f} value={values[f.key]} path={`${sec.key}.${f.key}`} problems={asProfileProblems(sec.key)} lookup={lookup} onChange={(v) => onChange({ ...values, [f.key]: v })} />;
      return agentVisible(f) ? (
        control
      ) : (
        <div key={f.key} className="space-y-1" data-grader-only-field={f.key}>
          <GraderOnly />
          {control}
        </div>
      );
    });
  // E-027 §7: the kept items of an AI proposal from the SME's document go into this draft, then save as the SME's own.
  const applyDocument = async (kept: DocItem[]) => {
    setFailures({});
    update((prev) => applyDocItems(form, prev, kept, ctx.rubricDefaults) as unknown as Output);
    return flush();
  };
  const tabKeys = (t: TaskTab) => [t.key, ...(t.folded ? [t.folded.key] : [])];
  const tabProblems = (t: TaskTab) => problems.filter((p) => tabKeys(t).includes(p.section));
  const statuses = tabs.map((t) => tabStatus(tabProblems(t).length, tabKeys(t).reduce((n, k) => n + (failures[k] ?? 0), 0), tabKeys(t).every((k) => contentEmpty(value.sections?.[k]))));
  // E-027 §2: Submit opens when every tab is complete (the server still runs every check at Submit).
  const allComplete = problems.length === 0 && statuses.every((x) => x === 'complete');

  const bodyOf = (s: ProfileSectionV2): React.ReactNode => {
    const c = value.sections?.[s.key] ?? {};
    const kind = s.kind as SectionKind;
    if (kind === 'sop') return <SopSection s={s} c={c as SopLinks} ctx={ctx} set={(v) => setSection(s.key, v as Record<string, unknown>)} ro={ro} />;
    if (kind === 'procedure') {
      const values = (c.values && typeof c.values === 'object' ? c.values : {}) as Record<string, unknown>;
      const linked = taskSectionsOf(form).find((x) => x.kind === 'sop');
      const conditional = linked ? ((value.sections?.[linked.key] as SopLinks | undefined)?.conditional ?? []) : [];
      // D-171: with an Applicable rules tab, a decision point offers only the task's applicable rules.
      const applicable = applicableRuleIds(form, value);
      const rulesTab = sections.find((x) => x.kind === 'rules');
      const rules = applicable ? ctx.rules.filter((r) => applicable.has(r.ruleId)) : ctx.rules;
      const rulesHint = applicable ? (rules.length ? `One of this task’s applicable rules (${rulesTab!.title} tab)` : `Pick the task’s rules on the ${rulesTab!.title} tab first`) : 'From the published library revision';
      return (
        <div className="space-y-4">
          {fields(s, values, (v) => setSection(s.key, { ...c, values: v }))}
          <DecisionPoints items={(c.decisionPoints as DecisionPoint[]) ?? []} rules={rules} rulesHint={rulesHint} conditional={conditional} set={(v) => setSection(s.key, { ...c, decisionPoints: v })} ro={ro} />
        </div>
      );
    }
    if (kind === 'cases' && job) {
      // D-194: the job's cases and their expected answers are grader-only: neither the SME nor the agent sees them.
      return (
        <div className="space-y-3" data-job-cases={job.count}>
          <p className="text-sm">
            This task is the job: the agent works the case assigned to it from the queue, one per run. Its <strong>{job.count}</strong> case{job.count === 1 ? '' : 's'} and their expected answers come from the case keys the Admin loaded.
          </p>
          <p className="text-sm text-fg-muted">The grader checks every case against its own key. The keys are grader-only: they aren’t shown here, and the agent never sees them.</p>
          {job.cases?.length ? <JobCaseTimelines cases={job.cases} ctx={ctx} overrides={overrides} timeZone={timeZone} /> : null}
          <AnswerContract form={form} />
          {s.fields.length > 0 && fields(s, (c.values as Record<string, unknown>) ?? {}, (v) => setSection(s.key, { ...c, values: v }))}
        </div>
      );
    }
    if (kind === 'cases') {
      const cases = (c.cases as TaskCase[]) ?? [];
      return (
        <div className="space-y-3">
          <p className="text-sm text-fg-muted">Each case is a base fixture with one change, and a hidden expected outcome the grader checks. The agent never sees this section.</p>
          <AnswerContract form={form} />
          {tools && (
            <datalist id={TOOLS_LIST}>
              {tools.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          )}
          {s.fields.length > 0 && fields(s, (c.values as Record<string, unknown>) ?? {}, (v) => setSection(s.key, { ...c, values: v }))}
          {cases.map((k, i) => (
            <CaseCard key={i} c={k} i={i} ctx={ctx} entity={entity} withClock={withProfiles} withDecision={withDecision} decisions={decisions} tools={tools} controls={caseControls} rulesCited={rulesCited} keyFields={keyFields} overrides={overrides} timeZone={timeZone} ro={ro} set={(v) => setSection(s.key, { ...c, cases: cases.map((x, j) => (j === i ? v : x)) })} remove={() => setSection(s.key, { ...c, cases: cases.filter((_, j) => j !== i) })} />
          ))}
          {!ro && (
            <button type="button" className={button} onClick={() => setSection(s.key, { ...c, cases: [...cases, structuredClone(NEW_CASE)] })}>
              Add a case
            </button>
          )}
          {!ro && <EdgeCaseRequestBox taskId={task.id} dataset={ctx.dataset} />}
        </div>
      );
    }
    if (kind === 'rubric') {
      const r = c as RubricDraft & Record<string, unknown>;
      // A new rubric starts from the template and the project (rubricStartV2): the scale's criteria (C1…, each with the
      // scale's points and, when the template checks it itself, the check's grader kind), the project's pass mark, the
      // template's critical failures (CF1…), then the project's own (numbered after them; not when the template sets every
      // control and its check, A1 §4). D-196: an editable task saves it (the effect above), so what the tab shows is stored.
      const start: RubricDraft = rubricFillV2(form, r, ctx.rubricDefaults) ?? r;
      return (
        <div className="space-y-4">
          {s.fields.length > 0 && fields(s, (c.values as Record<string, unknown>) ?? {}, (v) => setSection(s.key, { ...start, values: v }))}
          <RubricSection form={form} r={start} ctx={ctx} set={(v) => setSection(s.key, { ...v, ...(c.values ? { values: c.values } : {}) })} ro={ro} />
        </div>
      );
    }
    if (kind === 'facts')
      return (
        <div className="space-y-4">
          {ctx.profiles.length > 0 || form.sections.some((x) => x.kind === 'profile' && x.level === 'project') ? (
            <div>
              <Label text="Profile *" hint="Where this scenario happens (for example Next Bank US): its calendar, queues, due times and who may do what apply." htmlFor={`${s.key}-profile`} />
              <select id={`${s.key}-profile`} className={input} disabled={ro} value={(c.profileKey as string) ?? ''} onChange={(e) => {
                const p = ctx.profiles.find((x) => x.key === e.target.value);
                setSection(s.key, { ...c, profileKey: p?.key, profileVersion: p?.version });
              }}>
                <option value="">Choose…</option>
                {ctx.profiles.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.name} ({p.entity}, version {p.version})
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          {fields(s, c, (v) => setSection(s.key, { ...c, ...v }))}
        </div>
      );
    if (kind === 'rules') {
      // D-171 (E-027 §6): Applicable rules: published rules from the library revision (read-only id, version, source and
      // quote); the author writes what each applies to, why, and any exception.
      const others = s.fields.filter((f) => f.type !== 'policy_citation');
      return (
        <div className="space-y-4">
          {citationFieldsOf(s).map((f) => (
            <div key={f.key} className="space-y-1">
              {!agentVisible(f) && <GraderOnly />}
              <RuleCitationPicker
                taskId={task.id}
                field={f as ItemField}
                value={c[f.key]}
                onChange={(v) => setSection(s.key, { ...c, [f.key]: v })}
                readOnly={ro}
                initialLibrary={(ctx.ruleLibrary as LibraryView | undefined) ?? null}
                revisionLabel="library revision"
                renderNote={(sub, item, i, set) => <FieldControl field={sub as ProfileSectionV2['fields'][number]} value={item[sub.key]} path={`${s.key}.${f.key}[${i}].${sub.key}`} problems={asProfileProblems(s.key)} lookup={lookup} onChange={set} />}
              />
            </div>
          ))}
          {others.length > 0 && fields({ ...s, fields: others }, c, (v) => setSection(s.key, { ...c, ...v }))}
        </div>
      );
    }
    if (kind === 'output')
      return (
        <div className="space-y-4">
          <AnswerContract form={form} />
          {fields(s, c, (v) => setSection(s.key, v))}
        </div>
      );
    return <div className="space-y-4">{fields(s, c, (v) => setSection(s.key, v))}</div>;
  };

  let body: React.ReactNode = null;
  if (tab) {
    const main = bodyOf(tab.section);
    const f = tab.folded;
    body = f ? (
      <div className="space-y-4">
        <StartingPoint facts={f} c={factsNow} ctx={ctx} firstCase={firstCase} job={job} ro={ro} set={(v) => setSection(f.key, v)}>
          {f.fields.length > 0 && fields(f, factsNow, (v) => setSection(f.key, { ...factsNow, ...v }))}
        </StartingPoint>
        {main}
      </div>
    ) : (
      main
    );
  }
  const graderOnlyTab = (t: TaskTab) => HIDDEN_KINDS.has(t.section.kind);
  const onTabKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight') go(active + 1);
    else if (e.key === 'ArrowLeft') go(active - 1);
  };

  return (
    <div className="max-w-4xl min-w-0 space-y-4" data-sections-editor={form.profileId}>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="min-w-0 break-words text-xl font-semibold">{taskTitleV2(form, value) || 'New task'}</h1>
        <SaveIndicator state={state} readOnly={ro} />
        <button type="button" className={`${button} ml-auto`} onClick={() => window.dispatchEvent(new CustomEvent('praxis:open-help'))} data-help-ai>
          Help (AI)
        </button>
        <button type="button" className={button} aria-pressed={agent} onClick={() => setAgent((x) => !x)} data-view-as-agent>
          {agent ? 'Back to the form' : 'View as agent'}
        </button>
      </div>
      <p className="text-xs text-fg-muted">
        {task.template.workflow} · form {form.profileId} v{form.version} · revision {task.revision}
        {ctx.libraryRevision ? ` · library revision ${ctx.libraryRevision.revision}` : ''}
      </p>
      {!ctx.ready && !task.readOnly && (
        <p role="status" className="rounded-md border border-warning p-3 text-sm" data-not-ready>
          The project’s setup is not finished yet. You can read the form now and write the task as soon as the PM finishes the setup.
        </p>
      )}
      {/* E-027 §2: Run checks and Submit stay at the top on every tab. */}
      {!ro && (
        <SubmitPanel
          layout="bar"
          taskId={task.id}
          flush={flush}
          revision={currentRevision}
          onSubmitted={onSubmitted}
          blocked={allComplete ? undefined : 'Complete every tab to submit.'}
          onResult={(r) => setFailures(r.checks.filter((x) => !x.ok && x.severity !== 'warning').reduce<Record<string, number>>((m, x) => ({ ...m, [x.section]: (m[x.section] ?? 0) + 1 }), {}))}
          sectionTitles={Object.fromEntries(sections.map((x) => [x.key, x.title]))}
          onGoTo={(key) => go(Math.max(0, tabIndexOf(key)))}
        />
      )}
      {!ro && !agent && <DocumentDraftCard taskId={task.id} form={form} ctx={ctx} apply={applyDocument} defaultCaseId={job ? null : (firstCase?.caseId ?? null)} job={job} />}
      {agent ? (
        <AgentView form={form} output={value} ctx={ctx} />
      ) : (
        <>
          <div role="tablist" aria-label="Task sections" className="flex flex-wrap gap-1 border-b border-line" onKeyDown={onTabKey}>
            {tabs.map((t, i) => {
              const st = STATUS[statuses[i]!];
              return (
                <button key={t.key} type="button" role="tab" id={`tab-${t.key}`} aria-selected={i === active} aria-controls={i === active ? `panel-${t.key}` : undefined} tabIndex={i === active ? 0 : -1} onClick={() => go(i)} className={`rounded-t-md border border-b-0 px-3 py-1.5 text-sm ${i === active ? 'border-line bg-surface font-semibold' : 'border-transparent text-fg-muted'}`} data-tab-status={statuses[i]}>
                  {t.title}{' '}
                  <span aria-hidden="true" className={`text-xs ${st.cls}`}>
                    {st.mark}
                  </span>
                  <span className="sr-only">
                    {' '}
                    ({st.text}
                    {graderOnlyTab(t) ? ', grader only' : ''})
                  </span>
                </button>
              );
            })}
          </div>
          {tab && (
            <section role="tabpanel" id={`panel-${tab.key}`} aria-labelledby={`tab-${tab.key}`} className="space-y-4 rounded-md border border-line p-4" data-section-kind={tab.section.kind}>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold">{tab.title}</h2>
                {graderOnlyTab(tab) && <GraderOnly />}
              </div>
              <p className="text-sm" data-instruction>
                {instruction}
              </p>
              <Problems items={tabProblems(tab)} />
              {/* Read-only (an approved task, or the project's setup not finished): every control in the tab. */}
              <fieldset disabled={ro} className="min-w-0 space-y-4">
                {body}
              </fieldset>
              <div className="flex flex-wrap gap-2">
                {!ro && (
                  <button type="button" className={button} onClick={() => void flush()} data-save>
                    Save
                  </button>
                )}
                {active < tabs.length - 1 && (
                  <button type="button" className={button} onClick={() => go(active + 1)} data-next>
                    Next: {tabs[active + 1]!.title} →
                  </button>
                )}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
