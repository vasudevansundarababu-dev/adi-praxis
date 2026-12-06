import type { ComponentType, ReactNode } from 'react';
import type { ItemField } from '../template-profile';
import { agentViewV2, caseScriptLines, graderKindHelp, keyOutputFields, keyOutputsText, sectionValue, taskSectionsOf, taskTimeZoneOf, templateControlOf, templateCriterionCheckOf, type DecisionPoint, type RubricContent, type SopLinks, type TaskCase, type TaskContextV2, type TemplateProfileV2 } from '../template-profile';
import { CaseTimelineView } from './case-timeline';

/**
 * E-021: a task written in a template's own sections (v2 form), as a reviewer reads it (the PM in the console, the
 * expert reviewer in the SME app): every task-level section in the template's order, each kind in its own layout. Hidden
 * content (test cases with their keys, the rubric) is marked; "What the agent sees" shows exactly what the agent
 * receives, with the project's profiles and SOPs (`ctx`) when given. Each app passes its own field renderer.
 */
export type FieldValueRenderer = ComponentType<{ field: ItemField; value: unknown }>;
/** What "What the agent sees" needs from the project: its SOPs and its confirmed profiles (every confirmed version). */
/** D-198: with `dataset` (the time layer), each case's timeline shows in the Cases table. */
export type AgentViewContext = Pick<TaskContextV2, 'sops' | 'profiles'> & Partial<Pick<TaskContextV2, 'projectSections' | 'dataset'>>;
const TH = 'py-1 pr-3 text-left text-xs font-semibold text-fg-muted';
const TD = 'py-2 pr-3 align-top';
/** A subset of a record or of a call's output (D-160), as one line; a non-empty object only. */
const fieldsText = (v: unknown) => (v && typeof v === 'object' && Object.keys(v).length ? JSON.stringify(v) : typeof v === 'string' ? v : '');

function Fields({ fields, values, FieldValue }: { fields: ItemField[]; values: Record<string, unknown>; FieldValue: FieldValueRenderer }) {
  const shown = fields.filter((f) => values[f.key] !== undefined && values[f.key] !== '');
  if (!shown.length) return null;
  return (
    <dl className="grid gap-3 md:grid-cols-2">
      {shown.map((f) => (
        <div key={f.key} className={f.type === 'long_text' ? 'md:col-span-2' : ''}>
          <dt className="text-xs text-fg-muted">
            {f.label}
            {f.visibility && f.visibility !== 'author_and_agent' ? ' (private)' : ''}
          </dt>
          <dd className="text-sm">
            <FieldValue field={f} value={values[f.key]} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function SectionsReadView({ form, output, ctx, FieldValue }: { form: TemplateProfileV2; output: Record<string, unknown> | null; ctx?: AgentViewContext | null; FieldValue: FieldValueRenderer }) {
  if (!output) return <p className="card p-4 text-sm text-fg-muted">Nothing written yet.</p>;
  const agent = agentViewV2(form, output, ctx ?? undefined);
  return (
    <div className="space-y-4" data-sections-read={form.profileId}>
      {taskSectionsOf(form).map((s, i) => {
        const c = sectionValue(output, s.key);
        let body: ReactNode;
        if (s.kind === 'sop') {
          const l = c as SopLinks;
          body = (
            <p className="text-sm">
              <span className="text-fg-muted">Primary:</span> <span className="font-mono">{l.primary ?? '—'}</span> · <span className="text-fg-muted">Conditional:</span> <span className="font-mono">{(l.conditional ?? []).join(', ') || 'none'}</span>
            </p>
          );
        } else if (s.kind === 'procedure') {
          const dps = (c.decisionPoints as DecisionPoint[] | undefined) ?? [];
          body = (
            <>
              <Fields fields={s.fields as ItemField[]} values={(c.values as Record<string, unknown>) ?? {}} FieldValue={FieldValue} />
              <table className="w-full text-sm">
                <thead>
                  <tr>
                    <th className={TH}>Step</th>
                    <th className={TH}>Rule</th>
                    <th className={TH}>Conditional SOP</th>
                    <th className={TH}>What to record</th>
                  </tr>
                </thead>
                <tbody>
                  {dps.map((d, j) => (
                    <tr key={j} className="border-t border-line">
                      <td className={TD}>{d.step}</td>
                      <td className={`${TD} font-mono text-xs`}>{d.ruleId ?? '—'}</td>
                      <td className={`${TD} font-mono text-xs`}>{d.sopId ?? '—'}</td>
                      <td className={TD}>{(d.record ?? []).join(', ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          );
        } else if (s.kind === 'cases') {
          const cases = (c.cases as TaskCase[] | undefined) ?? [];
          // D-160: a case names the rubric's critical failures it tests; they read with the rubric's own words.
          const rubricKey = taskSectionsOf(form).find((x) => x.kind === 'rubric')?.key;
          const failures = [...(((rubricKey ? sectionValue(output, rubricKey).criticalFailures : undefined) as { id?: string; text?: string }[] | undefined) ?? []), ...(form.declaredScale?.criticalFailures ?? [])];
          const control = (id: string) => `${id} ${failures.find((f) => f.id === id)?.text ?? ''}`.trim();
          // D-191: the output values the template's criterion checks compare (C1: the trigger result and checks).
          const keyFields = keyOutputFields(form);
          const keyText = (o: unknown) => keyOutputsText(keyFields, o);
          // D-198 (Studio v6, the time layer): a case's timeline and scripted outcomes come from its dataset version.
          const timeLayer = (f: TaskCase['baseFixture']) => (ctx?.dataset && f && f.datasetAlias === ctx.dataset.alias ? ctx.dataset.versions.find((v) => v.version === f.datasetVersion)?.caseScripts : undefined);
          const timeZone = ctx ? taskTimeZoneOf(form, output, ctx) : null;
          const scriptText = (script: unknown) =>
            caseScriptLines(script)
              .map((x) => `${x.operation}${x.match ? ` (${x.match})` : ''}: ${x.calls.join('; ')}`)
              .join(' · ');
          body = (
            <div className="overflow-x-auto">
              <Fields fields={s.fields as ItemField[]} values={(c.values as Record<string, unknown>) ?? {}} FieldValue={FieldValue} />
              <table className="w-full text-sm" data-cases-table>
                <thead>
                  <tr>
                    <th className={TH}>Case</th>
                    <th className={TH}>Fixture and change</th>
                    <th className={TH}>Expected outcome (hidden)</th>
                    <th className={TH}>Tool events, in order (hidden)</th>
                    <th className={TH}>Scripted outcomes</th>
                  </tr>
                </thead>
                <tbody>
                  {cases.map((k) => (
                    <tr key={k.caseId} className="border-t border-line">
                      <td className={`${TD} font-mono text-xs`}>{k.caseId}</td>
                      <td className={TD}>
                        {k.baseFixture ? <span className="block font-mono text-xs">{`${k.baseFixture.datasetAlias} ${k.baseFixture.datasetVersion} · ${k.baseFixture.caseId}`}</span> : null}
                        {k.change}
                        {/* A time-layer case's clock is the dataset's (in its timeline); a typed one isn't used. */}
                        {k.clock?.now && !timeLayer(k.baseFixture) ? <span className="block text-xs text-fg-muted">Now: {k.clock.now}</span> : null}
                      </td>
                      <td className={TD}>
                        <span aria-hidden="true">🔒 </span>
                        {k.expected?.decision?.replace(/_/g, ' ')}
                        {k.expected?.evidenceIds?.length ? <span className="block text-xs">Evidence: {k.expected.evidenceIds.join(', ')}</span> : null}
                        {(k.expected?.state ?? []).map((st, j) => (
                          <span key={j} className="block font-mono text-xs">{`${st.collection} ${fieldsText(st.match)}: ${JSON.stringify(st.fields)}`}</span>
                        ))}
                        {Array.isArray(k.expected?.rules) ? <span className="block text-xs">Rules that apply: {k.expected.rules.length ? k.expected.rules.join(', ') : 'none'}</span> : null}
                        {k.expected?.criticalControls?.length ? <span className="block text-xs text-fg-muted">Critical controls tested: {k.expected.criticalControls.map(control).join('; ')}</span> : null}
                        {keyFields.length && keyText(k.expected?.outputs) ? <span className="block text-xs" data-key-outputs>{keyText(k.expected?.outputs)}</span> : null}
                      </td>
                      <td className={TD}>{(k.expected?.events ?? []).map((e) => `${e.operationId}${fieldsText(e.result) ? ` ${fieldsText(e.result)}` : ''}`).join(' → ') || '—'}</td>
                      <td className={`${TD} text-xs`}>
                        {timeLayer(k.baseFixture) && k.baseFixture ? (
                          <CaseTimelineView view={timeLayer(k.baseFixture)} caseId={k.baseFixture.caseId} override={k.caseScript?.source === 'override' ? k.caseScript : null} timeZone={timeZone} compact />
                        ) : k.caseScript ? (
                          <span data-case-script={k.caseScript.source}>
                            {scriptText(k.caseScript.script) || '—'}
                            {k.caseScript.source === 'override' ? <span className="block text-fg-muted">Overridden for this task</span> : null}
                          </span>
                        ) : (
                          (k.script ?? []).map((x) => `${x.operationId} #${x.callN}: ${JSON.stringify(x.returns)}`).join('; ') || '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        } else if (s.kind === 'rubric') {
          const r = c as Partial<RubricContent>;
          const total = (r.criteria ?? []).reduce((n, x) => n + (x.points ?? 0), 0);
          body = (
            <>
              <Fields fields={s.fields as ItemField[]} values={(c.values as Record<string, unknown>) ?? {}} FieldValue={FieldValue} />
              <table className="w-full text-sm">
                <thead>
                  <tr>
                    <th className={TH}>Criterion</th>
                    <th className={TH}>What earns the points</th>
                    <th className={TH}>Points</th>
                    <th className={TH}>Graded by</th>
                  </tr>
                </thead>
                <tbody>
                  {(r.criteria ?? []).map((x) => (
                    <tr key={x.criterionId} className="border-t border-line">
                      <td className={`${TD} font-mono text-xs`}>{x.criterionId}</td>
                      <td className={TD}>
                        {x.text}
                        {x.award === 'anchored' && x.anchors?.length ? <span className="block text-xs text-fg-muted">Levels: {x.anchors.map((a) => `${a.points}: ${a.description}`).join(' · ')}</span> : null}
                      </td>
                      <td className={TD}>{x.points}</td>
                      {(() => {
                        // D-191: a criterion the template checks is graded by that check, whatever the author's earlier pick.
                        const checked = templateCriterionCheckOf(form.declaredScale, x.criterionId);
                        return (
                          <td className={TD}>
                            {(checked?.check.kind ?? x.grader?.kind)?.replace(/_/g, ' ')}
                            {checked ? (
                              <span className="block text-xs text-fg-muted" data-criterion-check={checked.id}>
                                Checked by the template: {checked.check.summary}
                              </span>
                            ) : graderKindHelp(x.grader?.kind) ? (
                              // D-197 (E-032): what the author's chosen kind checks.
                              <span className="block text-xs text-fg-muted" data-grader-help={x.grader?.kind}>
                                {graderKindHelp(x.grader?.kind)}
                              </span>
                            ) : null}
                          </td>
                        );
                      })()}
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-sm">
                Total {total} of {form.declaredScale?.total ?? '—'} · pass mark {r.passMark ?? '—'}
              </p>
              {r.criticalFailures?.length ? (
                <div className="mt-1 text-sm" data-critical-failures>
                  <span className="text-fg-muted">Critical failures (any one fails the case):</span>
                  <ul className="list-disc pl-5">
                    {r.criticalFailures.map((x, i) => {
                      // contracts-e022 addendum A1 §4: a template control's check, in the template's own words.
                      const check = templateControlOf(form.declaredScale, x.id)?.check;
                      return (
                        <li key={x.id ?? i}>
                          <span className="font-mono text-xs">{x.id}</span> {x.text}{' '}
                          {check ? (
                            <span className="block text-xs text-fg-muted" data-control-check={x.id}>
                              How it is checked: {check.summary}
                            </span>
                          ) : (
                            <span className="text-xs text-fg-muted">(detected by {x.grader?.kind?.replace(/_/g, ' ') ?? 'not chosen'})</span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
            </>
          );
        } else {
          body = (
            <>
              {s.kind === 'facts' && typeof c.profileKey === 'string' ? (
                <p className="mb-2 text-sm">
                  <span className="text-fg-muted">Profile:</span> {c.profileKey} (version {String(c.profileVersion ?? '—')})
                </p>
              ) : null}
              <Fields fields={s.fields as ItemField[]} values={c} FieldValue={FieldValue} />
            </>
          );
        }
        const hidden = s.kind === 'cases' || s.kind === 'rubric';
        return (
          <section key={s.key} className="card p-4" aria-labelledby={`rv-${s.key}`} data-section-kind={s.kind}>
            <h3 id={`rv-${s.key}`} className="font-semibold">
              {i + 1}. {s.title} {hidden && <span className="pill pill-warning">Hidden from the agent</span>}
            </h3>
            <div className="mt-2">{body}</div>
          </section>
        );
      })}
      <details className="card p-4" data-agent-view>
        <summary className="cursor-pointer font-semibold">What the agent sees</summary>
        {agent.sections.map((s) => (
          <div key={s.key} className="mt-3 text-sm">
            <p className="font-medium">{s.title}</p>
            {Object.keys(s.content).length > 0 && <pre className="whitespace-pre-wrap break-words text-xs">{JSON.stringify(s.content, null, 1)}</pre>}
            {s.lines && (
              <pre className="whitespace-pre-wrap break-words text-xs" data-agent-lines={s.key}>
                {s.lines.join('\n')}
              </pre>
            )}
          </div>
        ))}
        {agent.hidden.length > 0 && <p className="mt-3 text-xs text-fg-muted">Not shown to the agent: {agent.hidden.join(' · ')}.</p>}
      </details>
    </div>
  );
}
