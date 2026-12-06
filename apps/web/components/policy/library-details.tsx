'use client';

import { ISO_JURISDICTION, jurisdictionProblem, LIBRARY_CHANGE_KINDS, LIBRARY_CHANNELS, LIBRARY_CUSTOMER_TYPES, LIBRARY_ISSUERS, LIBRARY_PROCESSES, LIBRARY_PRODUCT_LINES, LIBRARY_RULE_KINDS, LIBRARY_SUBJECTS, type PolicyRuleBody } from '@praxis/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ConditionBuilder } from './condition-builder';
import type { FactOption } from './condition-builder-logic';
import { mutate } from '@/lib/client-api';
import { fixesFor, type FixField, type FixItem } from './fix-logic';
import { FIX_OUTLINE, FixHint, fixOpen } from './fix-nav';

/**
 * KYC Judgment v1 console gap (a): the rule page sets the condition and the policy library details C1 needs (kind,
 * issuer, ISO jurisdiction, subject, scope, effect, how the version takes effect, how it changes the version before it).
 * Saving is an ordinary rule edit; on an approved rule it makes a new draft, which the PM applies again.
 */
export interface LibraryForm {
  kind: string;
  issuer: string;
  jurisdiction: string;
  subject: string;
  process: string;
  customerTypes: string[];
  productLines: string[];
  channels: string[];
  effect: string;
  effectiveMode: string;
  changeKind: string;
  changeSummary: string;
  always: boolean;
  condition: string;
  /** A derived fact this rule defines (C1 derived_facts), e.g. us_person; its definition names catalog facts only. */
  definesId: string;
  definesDefinition: string;
  /** D-173: the regulation of the project's regulations library this rule implements ('' when none). */
  implementsRegulation: string;
}

export function libraryForm(body: PolicyRuleBody): LibraryForm {
  const l = body.library ?? {};
  return {
    kind: l.kind ?? '',
    issuer: l.issuer ?? '',
    jurisdiction: l.jurisdiction ?? '',
    subject: l.subject ?? '',
    process: l.scope?.process ?? '',
    customerTypes: l.scope?.customer_types ?? [],
    productLines: l.scope?.product_lines ?? [],
    channels: l.scope?.channels ?? [],
    effect: l.effect ?? 'obligation',
    effectiveMode: l.effectiveMode ?? 'from_date',
    changeKind: l.change?.kind ?? '',
    changeSummary: l.change?.summary ?? '',
    always: body.condition === null,
    condition: body.condition ? JSON.stringify(body.condition, null, 2) : '',
    definesId: l.defines?.id ?? '',
    definesDefinition: l.defines ? JSON.stringify(l.defines.definition, null, 2) : '',
    implementsRegulation: l.implementsRegulation ?? '',
  };
}

/** The body with the form applied, or the problems that stop saving it (nothing is guessed). */
export function libraryBody(body: PolicyRuleBody, f: LibraryForm): { body: PolicyRuleBody; problems: string[] } {
  const problems: string[] = [];
  let condition: unknown = body.condition;
  if (f.always) condition = null;
  else if (f.condition.trim()) {
    try {
      condition = JSON.parse(f.condition);
    } catch {
      problems.push('The condition is not valid JSON.');
    }
  } else condition = undefined;
  if (f.jurisdiction && !ISO_JURISDICTION.test(f.jurisdiction)) problems.push(`"${f.jurisdiction}" is not an ISO code: use US, or US-CA for California.`);
  else if (f.jurisdiction && jurisdictionProblem(f.jurisdiction)) problems.push(`${jurisdictionProblem(f.jurisdiction)} Use US, or US-CA for California.`);
  if (f.changeKind && !f.changeSummary.trim()) problems.push('Say in a short summary how this version changes the one before it.');
  let defines: unknown;
  if (f.definesId.trim()) {
    try {
      defines = { id: f.definesId.trim(), type: 'boolean', definition: JSON.parse(f.definesDefinition) };
    } catch {
      problems.push('The definition is not valid JSON.');
    }
  }
  const library = {
    ...(body.library ?? {}),
    ...(f.kind ? { kind: f.kind } : {}),
    ...(f.issuer ? { issuer: f.issuer } : {}),
    ...(f.jurisdiction ? { jurisdiction: f.jurisdiction } : {}),
    ...(f.subject ? { subject: f.subject } : {}),
    ...(f.process ? { scope: { process: f.process, ...(f.customerTypes.length ? { customer_types: f.customerTypes } : {}), ...(f.productLines.length ? { product_lines: f.productLines } : {}), ...(f.channels.length ? { channels: f.channels } : {}) } } : {}),
    effect: f.effect,
    effectiveMode: f.effectiveMode,
    ...(f.changeKind ? { change: { kind: f.changeKind, summary: f.changeSummary.trim() } } : {}),
    ...(defines ? { defines } : {}),
    ...(f.implementsRegulation ? { implementsRegulation: f.implementsRegulation } : {}),
  } as NonNullable<PolicyRuleBody['library']>;
  if (!f.definesId.trim()) delete (library as { defines?: unknown }).defines;
  if (!f.implementsRegulation) delete (library as { implementsRegulation?: unknown }).implementsRegulation;
  // Owner, 27 Nov 2026: "Applies always within its process" also clears the older "when it applies" sentence (and marks
  // the rule as applying everywhere), so the sentence no longer needs a source quote. The checks are unchanged.
  const applicability = f.always ? { ...body.applicability, universal: true, conditionText: null } : body.applicability;
  const next = { ...body, library, applicability, ...(condition === undefined ? {} : { condition }) } as PolicyRuleBody;
  return { body: next, problems };
}

const label = (v: string) => v.replace(/_/g, ' ');

export function LibraryDetailsEditor({ projectId, ruleId, contentHash, body, approved, fixes = [], regulations = [] }: { projectId: string; ruleId: string; contentHash: string; body: PolicyRuleBody; approved: boolean; fixes?: readonly FixItem[]; regulations?: { regulationId: string; title: string }[] }) {
  const router = useRouter();
  const [f, setF] = useState<LibraryForm>(() => libraryForm(body));
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof LibraryForm>(k: K, v: LibraryForm[K]) => setF((x) => ({ ...x, [k]: v }));
  const toggle = (k: 'customerTypes' | 'productLines' | 'channels', v: string) => set(k, f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v]);
  // D-122: the project's facts (case facts and the ones its rules define), for the condition rows.
  const [facts, setFacts] = useState<(FactOption & { origin: string })[] | null>(null);
  const [conditionProblems, setConditionProblems] = useState<string[]>([]);
  const [definesProblems, setDefinesProblems] = useState<string[]>([]);
  useEffect(() => {
    void fetch(`/api/v1/projects/${projectId}/policy/facts`, { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<{ items: { id: string; label: string | null; type: FactOption['type']; allowedValues: FactOption['allowedValues']; origin: string }[] }>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => setFacts(d.items.map((x) => ({ id: x.id, label: x.label, type: x.type, allowedValues: x.allowedValues ?? [], origin: x.origin }))))
      .catch(() => setFacts([]));
  }, [projectId]);
  async function save() {
    const out = libraryBody(body, f);
    const rows = [...(f.always ? [] : conditionProblems), ...(f.definesId.trim() ? definesProblems : [])];
    if (out.problems.length || rows.length) return setMsg({ kind: 'error', text: [...rows, ...out.problems].join(' ') });
    setBusy(true);
    const r = await mutate('PUT', `/projects/${projectId}/policy/rules/${ruleId}`, { expectedContentHash: contentHash, body: out.body });
    setBusy(false);
    if (!r.ok) return setMsg({ kind: 'error', text: r.error ?? 'Not saved.' });
    setMsg({ kind: 'ok', text: 'Saved.' });
    router.refresh();
  }
  // D-092: the review queue opens this page at a field (?focus=library | change | condition | defines).
  const focusOf: Partial<Record<string, string>> = { kind: 'library', changeKind: 'change' };
  // Owner, 27 Nov 2026: the field with something to fix has an amber outline and a hint under it, which goes away as
  // soon as the field is filled in (the server's checks are unchanged; they run again when you save).
  const fixField: Partial<Record<string, FixField>> = { kind: 'kind', issuer: 'issuer', subject: 'subject', process: 'process', changeKind: 'change' };
  const valueFor = (field: FixField): string | undefined => (field === 'change' ? (f.changeKind && f.changeSummary.trim() ? 'set' : '') : field === 'condition' ? (fixesFor(fixes, 'condition').every((x) => x.flag === 'condition_not_set') ? (f.always ? 'always' : f.condition) : undefined) : field === 'kind' || field === 'issuer' || field === 'subject' || field === 'process' || field === 'jurisdiction' ? f[field] : undefined);
  const outline = (field: FixField | undefined) => (field && fixOpen(fixes, field, valueFor(field)) ? FIX_OUTLINE : '');
  const select = (id: string, name: string, k: 'kind' | 'issuer' | 'subject' | 'process' | 'effect' | 'effectiveMode' | 'changeKind', options: readonly string[], none = 'Not set') => (
    <label htmlFor={id} className="flex flex-col text-sm">
      <span className="font-medium">{name}</span>
      <select id={id} className={`input mt-1 ${outline(fixField[k])}`} value={f[k]} data-focus={focusOf[k]} onChange={(e) => set(k, e.target.value)}>
        <option value="">{none}</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {label(o)}
          </option>
        ))}
      </select>
      {fixField[k] && <FixHint fixes={fixes} field={fixField[k]!} value={valueFor(fixField[k]!)} />}
    </label>
  );
  const checks = (legend: string, k: 'customerTypes' | 'productLines' | 'channels', options: readonly string[]) => (
    <fieldset className="text-sm">
      <legend className="font-medium">{legend}</legend>
      {options.map((o) => (
        <label key={o} className="mr-3 inline-flex items-center gap-1">
          <input type="checkbox" checked={f[k].includes(o)} onChange={() => toggle(k, o)} />
          {label(o)}
        </label>
      ))}
    </fieldset>
  );
  return (
    <section aria-labelledby="library-h" className="card mt-6 p-5" data-library-details>
      <h2 id="library-h" className="text-lg font-semibold">
        Library details
      </h2>
      <p className="text-sm text-fg-muted">
        What the policy library (C1) needs: when the rule applies (its condition over the case’s facts) and how it is classified. {approved ? 'This rule is approved: saving makes a new draft version, which you apply again.' : 'Saving updates this draft.'}
      </p>
      <div className="mt-3 grid gap-3 md:grid-cols-3">
        {select('lib-kind', 'Kind', 'kind', LIBRARY_RULE_KINDS)}
        {select('lib-issuer', 'Issuer', 'issuer', LIBRARY_ISSUERS)}
        <label htmlFor="lib-jurisdiction" className="flex flex-col text-sm">
          <span className="font-medium">Jurisdiction (ISO: US, US-CA)</span>
          <input id="lib-jurisdiction" className={`input mt-1 ${outline('jurisdiction')}`} value={f.jurisdiction} onChange={(e) => set('jurisdiction', e.target.value.trim().toUpperCase())} />
          <FixHint fixes={fixes} field="jurisdiction" value={valueFor('jurisdiction')} />
        </label>
        {(regulations.length > 0 || f.implementsRegulation) && (
          <label htmlFor="lib-regulation" className="flex flex-col text-sm" data-implements-regulation>
            <span className="font-medium">Implements regulation</span>
            <select id="lib-regulation" className="input mt-1" value={f.implementsRegulation} onChange={(e) => set('implementsRegulation', e.target.value)}>
              <option value="">Not set</option>
              {f.implementsRegulation && !regulations.some((g) => g.regulationId === f.implementsRegulation) && <option value={f.implementsRegulation}>{f.implementsRegulation} (not in the confirmed regulations)</option>}
              {regulations.map((g) => (
                <option key={g.regulationId} value={g.regulationId}>
                  {g.regulationId}: {g.title}
                </option>
              ))}
            </select>
          </label>
        )}
        {select('lib-subject', 'Evaluated for', 'subject', LIBRARY_SUBJECTS)}
        {select('lib-process', 'Process', 'process', LIBRARY_PROCESSES)}
        {select('lib-effect', 'Effect', 'effect', ['obligation', 'withdrawn'])}
        {select('lib-mode', 'Takes effect', 'effectiveMode', ['from_date', 'scenario_only'])}
        {select('lib-change', 'Change from the version before', 'changeKind', LIBRARY_CHANGE_KINDS, 'First version / none')}
        <label htmlFor="lib-change-summary" className="flex flex-col text-sm">
          <span className="font-medium">Change summary</span>
          <input id="lib-change-summary" className="input mt-1" value={f.changeSummary} onChange={(e) => set('changeSummary', e.target.value)} />
        </label>
      </div>
      <div className="mt-3 space-y-2">
        {checks('Customer types', 'customerTypes', LIBRARY_CUSTOMER_TYPES)}
        {checks('Product lines', 'productLines', LIBRARY_PRODUCT_LINES)}
        {checks('Channels', 'channels', LIBRARY_CHANNELS)}
      </div>
      <div className={`mt-3 rounded ${outline('condition')}`} data-focus="condition" id="fix-condition" tabIndex={-1}>
        <label className="inline-flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.always} onChange={(e) => set('always', e.target.checked)} />
          Applies always within its process (no condition)
        </label>
        {f.always && body.applicability?.conditionText && (
          <p className="mt-1 text-xs text-warning" data-always-note>
            This also removes the “when it applies” sentence: “{body.applicability.conditionText}”. Saving makes the rule apply to every case in its process, so that sentence no longer needs a quote.
          </p>
        )}
        {/* D-122: rows (fact, how it compares, value), not JSON. */}
        {!f.always && <ConditionBuilder id="lib-condition" label="When it applies, over the case’s facts" value={f.condition} onChange={(j) => set('condition', j)} facts={facts} onProblems={setConditionProblems} />}
        <FixHint fixes={fixes} field="condition" value={valueFor('condition')} />
      </div>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer font-medium">This rule defines a fact (for example “US person”)</summary>
        <label htmlFor="lib-defines-id" className="mt-2 flex flex-col">
          <span>Fact name (lower case, e.g. us_person)</span>
          <input id="lib-defines-id" data-focus="defines" className="input mt-1" value={f.definesId} onChange={(e) => set('definesId', e.target.value.trim())} />
        </label>
        <ConditionBuilder id="lib-defines-def" label="True when (facts of the case only, not other defined facts)" value={f.definesDefinition} onChange={(j) => set('definesDefinition', j)} facts={facts ? facts.filter((x) => x.origin !== 'derived') : null} onProblems={setDefinesProblems} />
      </details>
      {msg && (
        <p role={msg.kind === 'error' ? 'alert' : 'status'} className={`mt-2 text-sm ${msg.kind === 'error' ? 'text-error' : ''}`}>
          {msg.text}
        </p>
      )}
      <button type="button" className="btn btn-primary mt-3" disabled={busy} onClick={() => void save()}>
        {busy ? 'Saving…' : 'Save library details'}
      </button>
    </section>
  );
}
