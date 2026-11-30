import { agentViewV2, sectionValue, taskSectionsOf, type DecisionPoint, type ItemField, type RubricContent, type SopLinks, type TaskCase, type TemplateProfileV2 } from '@praxis/shared';
import { FieldValue } from './task-page';

/**
 * E-021: a task written in a template's own sections (v2 form), as the reviewer reads it: every task-level section in the
 * template's order, each kind in its own layout. Hidden content (test cases with their keys, the rubric) is marked; "What
 * the agent sees" shows exactly what the agent receives.
 */
const TH = 'py-1 pr-3 text-left text-xs font-semibold text-fg-muted';
const TD = 'py-2 pr-3 align-top';

function Fields({ fields, values }: { fields: ItemField[]; values: Record<string, unknown> }) {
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

export function SectionsReadView({ form, output }: { form: TemplateProfileV2; output: Record<string, unknown> | null }) {
  if (!output) return <p className="card p-4 text-sm text-fg-muted">Nothing written yet.</p>;
  const agent = agentViewV2(form, output);
  return (
    <div className="space-y-4" data-sections-read={form.profileId}>
      {taskSectionsOf(form).map((s, i) => {
        const c = sectionValue(output, s.key);
        let body: React.ReactNode;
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
              <Fields fields={s.fields as ItemField[]} values={(c.values as Record<string, unknown>) ?? {}} />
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
          body = (
            <div className="overflow-x-auto">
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
                        {k.clock?.now ? <span className="block text-xs text-fg-muted">Now: {k.clock.now}</span> : null}
                      </td>
                      <td className={TD}>
                        <span aria-hidden="true">🔒 </span>
                        {k.expected?.decision?.replace(/_/g, ' ')}
                        {k.expected?.evidenceIds?.length ? <span className="block text-xs">Evidence: {k.expected.evidenceIds.join(', ')}</span> : null}
                        {(k.expected?.state ?? []).map((st, j) => (
                          <span key={j} className="block font-mono text-xs">{`${st.collection} ${st.match}: ${JSON.stringify(st.fields)}`}</span>
                        ))}
                        {k.expected?.criticalControls?.length ? <span className="block text-xs text-fg-muted">Critical: {k.expected.criticalControls.join('; ')}</span> : null}
                      </td>
                      <td className={TD}>{(k.expected?.events ?? []).map((e) => `${e.operationId} ${e.result}`).join(' → ') || '—'}</td>
                      <td className={`${TD} text-xs`}>{(k.script ?? []).map((x) => `${x.operationId} #${x.callN}: ${JSON.stringify(x.returns)}`).join('; ') || '—'}</td>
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
                      <td className={TD}>{x.text}</td>
                      <td className={TD}>{x.points}</td>
                      <td className={TD}>{x.grader?.kind?.replace(/_/g, ' ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-sm">
                Total {total} of {form.declaredScale?.total ?? '—'} · pass mark {r.passMark ?? '—'}
                {r.criticalFailures?.length ? ` · critical failures: ${r.criticalFailures.join('; ')}` : ''}
              </p>
            </>
          );
        } else {
          body = (
            <>
              {s.kind === 'facts' && typeof c.profileKey === 'string' ? (
                <p className="mb-2 text-sm">
                  <span className="text-fg-muted">Bank profile:</span> {c.profileKey} (version {String(c.profileVersion ?? '—')})
                </p>
              ) : null}
              <Fields fields={s.fields as ItemField[]} values={c} />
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
            <pre className="whitespace-pre-wrap break-words text-xs">{JSON.stringify(s.content, null, 1)}</pre>
          </div>
        ))}
        {agent.hidden.length > 0 && <p className="mt-3 text-xs text-fg-muted">Not shown to the agent: {agent.hidden.join(' · ')}.</p>}
      </details>
    </div>
  );
}
