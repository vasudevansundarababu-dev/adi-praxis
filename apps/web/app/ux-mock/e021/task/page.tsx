import Link from 'next/link';
import { SOPS, TASK } from '../data';
import { Back, Field, Help, Pill, Table, Td } from '../ui';

const SECTIONS = [
  ['scenario', 'Scenario', 'done'],
  ['facts', 'Facts', 'done'],
  ['sops', 'Primary and conditional SOPs', 'done'],
  ['decisions', 'Decision points', 'done'],
  ['cases', 'Test cases', 'current'],
  ['rubric', 'Rubric', 'todo'],
] as const;

function Section({ id, n, title, kind, children }: { id: string; n: number; title: string; kind: string; children: React.ReactNode }) {
  return (
    <section id={id} className="card mt-4 p-4" data-section-kind={kind}>
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 className="text-lg font-semibold">{n}. {title}</h2>
        <span className="text-xs text-fg-muted">kind: {kind}</span>
      </div>
      {children}
    </section>
  );
}

export default function TaskFormMock() {
  const total = TASK.rubric.reduce((n, c) => n + c.points, 0);
  return (
    <div>
      <Back />
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{TASK.title}</h1>
        <Pill tone="warning">{TASK.status}</Pill>
      </div>
      <p className="mt-1 text-sm text-fg-muted">One task is one scenario. The sections below come from the template (AML UC1: Alert triage, version 3), in its order.</p>
      <ol className="stepper mt-4">
        {SECTIONS.map(([key, label, state], i) => (
          <li key={key} data-state={state}><span className="dot">{state === 'done' ? '✓' : i + 1}</span><a href={`#${key}`} className="hover:underline">{label}</a></li>
        ))}
      </ol>
      <div className="mt-4 flex flex-wrap gap-2">
        <Link href="/ux-mock/e021/task/agent" className="btn btn-secondary">View as agent</Link>
        <button className="btn btn-secondary" type="button">Save draft</button>
        <button className="btn btn-primary" type="button" disabled>Submit for review</button>
        <span className="self-center text-sm text-fg-muted">Submit opens when every section’s checks pass (Rubric is not filled yet).</span>
      </div>

      <Section id="scenario" n={1} title="Scenario" kind="task">
        <Field label="What the agent is asked to do *" hint="Visible to the agent"><textarea className="input min-h-24 w-full" defaultValue={TASK.scenario} /></Field>
      </Section>

      <Section id="facts" n={2} title="Facts" kind="facts">
        <dl className="mt-2 grid gap-x-6 gap-y-2 text-sm md:grid-cols-2">
          {TASK.facts.map(([k, v]) => (
            <div key={k}><dt className="text-xs text-fg-muted">{k}</dt><dd className="font-medium">{v}</dd></div>
          ))}
        </dl>
        <p className="mt-2 text-xs text-fg-muted">The entity picks the bank profile (Next Bank India): queues, due times and the clock come from it.</p>
      </Section>

      <Section id="sops" n={3} title="Primary and conditional SOPs" kind="sop">
        <p className="text-sm text-fg-muted">Pick from the project’s approved SOPs (library revision 3).</p>
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          <Field label="Primary SOP *"><select className="input w-full" defaultValue="TRIAGE-01">{SOPS.filter((s) => s.use === 'Primary').map((s) => <option key={s.id} value={s.id}>{s.id} {s.title} (v{s.version})</option>)}</select></Field>
          <fieldset className="text-sm">
            <legend className="font-medium">Conditional SOPs the agent may switch to</legend>
            {SOPS.filter((s) => s.use === 'Conditional').map((s) => (
              <label key={s.id} className="mt-1 flex items-center gap-2">
                <input type="checkbox" defaultChecked={s.status === 'Approved'} disabled={s.status !== 'Approved'} />
                <span className="font-mono text-xs">{s.id}</span> {s.title} {s.status !== 'Approved' && <span className="text-xs text-fg-muted">(draft, not approved)</span>}
              </label>
            ))}
          </fieldset>
        </div>
      </Section>

      <Section id="decisions" n={4} title="Decision points" kind="procedure">
        <p className="text-sm text-fg-muted">For each step of the primary SOP: the rule that decides it, the conditional SOP it sends the agent to, and what the agent must record.</p>
        <Table head={['Step (TRIAGE-01)', 'Rule', 'Conditional SOP', 'What to record']}>
          {TASK.decisionPoints.map((d) => (
            <tr key={d.step} className="border-t border-line">
              <Td>{d.step}</Td>
              <Td>{d.rule}</Td>
              <Td>{d.sop === '—' ? <span className="text-fg-muted">None</span> : <Pill tone="info">{d.sop}</Pill>}</Td>
              <Td>{d.record}</Td>
            </tr>
          ))}
        </Table>
        <button className="btn btn-secondary mt-2" type="button">Add a decision point</button>
      </Section>

      <Section id="cases" n={5} title="Test cases" kind="cases">
        <p className="text-sm text-fg-muted">Each case is the base fixture (dataset 5, case RM-BASE-07) with one change. The expected outcome and the event sequence are hidden from the agent and go to the grader only.</p>
        <Table head={['Case', 'Fixture change', 'Expected outcome (hidden)', 'Expected tool events, in order (hidden)', 'Critical control']}>
          {TASK.cases.map((c) => (
            <tr key={c.id} className="border-t border-line" data-case={c.id}>
              <Td mono>{c.id}</Td>
              <Td>{c.change}</Td>
              <Td><span aria-hidden="true">🔒 </span>{c.outcome}</Td>
              <Td>{c.events === '—' ? <span className="text-fg-muted">None</span> : c.events.split(' → ').map((e, i, a) => (
                <span key={i}><span className="rounded border border-line px-1 text-xs">{e}</span>{i < a.length - 1 && ' → '}</span>
              ))}</Td>
              <Td>{c.critical}</Td>
            </tr>
          ))}
        </Table>
        <p className="mt-2 text-sm"><Pill tone="success">6 of 6 cases have a key</Pill></p>
      </Section>

      <Section id="rubric" n={6} title="Rubric" kind="rubric">
        <p className="text-sm text-fg-muted">Scale from the template: 4 criteria × 25 points, all or zero. Pass at 75. Any critical failure fails the case.</p>
        <Table head={['Criterion', 'Award condition', 'Points', 'Graded by']}>
          {TASK.rubric.map((c) => (
            <tr key={c.id} className="border-t border-line">
              <Td mono>{c.id}</Td>
              <Td><textarea className="input min-h-12 w-full" rows={2} defaultValue={c.text} aria-label={`${c.id} award condition`} /></Td>
              <Td>{c.points}</Td>
              <Td>{c.grader}</Td>
            </tr>
          ))}
        </Table>
        <p className="mt-2 text-sm">Total {total} of 100 · pass mark 75</p>
        <h3 className="mt-4 font-semibold">Critical failures</h3>
        <ul className="list-disc pl-5 text-sm">{TASK.critical.map((c) => <li key={c}>{c}</li>)}</ul>
      </Section>
      <Help>HIDDEN OUTCOME. What the right answer is for a case, including the order of tool events (for example “primary rejected, then backup accepted”). The grader checks the agent’s actions against it; the agent never sees it.</Help>
    </div>
  );
}
