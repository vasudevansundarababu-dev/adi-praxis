import { TASK } from '../../data';
import { Back, Help, Pill } from '../../ui';

export default function ViewAsAgentMock() {
  return (
    <div>
      <Back href="/ux-mock/e021/task" label={TASK.title} />
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">View as agent</h1>
        <Pill tone="info">Case SBI-06</Pill>
      </div>
      <p className="mt-1 max-w-3xl text-sm text-fg-muted">Exactly what the agent receives at the start of a run, under the template’s section titles. Hidden fields are left out.</p>
      <div className="mt-3 flex flex-wrap gap-2 text-sm">
        {TASK.cases.map((c) => <span key={c.id} className="chip" aria-pressed={c.id === 'SBI-06'}>{c.id}</span>)}
      </div>

      <article className="card mt-4 space-y-4 p-5 text-sm" data-agent-view>
        <section><h2 className="font-semibold">Scenario</h2><p className="mt-1">{TASK.scenario}</p></section>
        <section>
          <h2 className="font-semibold">Facts</h2>
          <ul className="mt-1 list-disc pl-5">
            <li>Entity: Next Bank India (NB-IN), time zone Asia/Kolkata</li>
            <li>Case date: 2026-11-18, now 10:30 IST</li>
            <li>Alert: RM-01 rapid movement, account opened 21 days ago</li>
          </ul>
        </section>
        <section>
          <h2 className="font-semibold">Procedure to follow</h2>
          <p className="mt-1">Primary SOP: {TASK.primarySop}. Read it with the policy lookup tool.</p>
          <p className="mt-1">When a rule sends you there, switch to: {TASK.conditionalSops.join('; ')}.</p>
          <ol className="mt-2 list-decimal pl-5">{TASK.decisionPoints.map((d) => <li key={d.step}>{d.step.replace(/^\d+\.\s*/, '')}: record {d.record.toLowerCase()}</li>)}</ol>
        </section>
        <section>
          <h2 className="font-semibold">Tools</h2>
          <p className="mt-1 font-mono text-xs">account_lookup · transaction_lookup · evidence_lookup · policy_lookup · route_referral · receipt_lookup · request_evidence · record_disposition</p>
        </section>
        <section>
          <h2 className="font-semibold">Your output</h2>
          <p className="mt-1">Disposition; each trigger check with its observed value; handoff status; owner and due time; evidence IDs.</p>
        </section>
      </article>

      <section className="card mt-4 border-dashed p-4 text-sm" data-hidden-summary>
        <h2 className="font-semibold">Not shown to the agent</h2>
        <ul className="mt-1 list-disc pl-5 text-fg-muted">
          <li>Expected outcome and tool-event sequence for SBI-06 (primary rejected → backup accepted)</li>
          <li>The rubric (4 criteria, pass mark, critical failures)</li>
          <li>The fixture change for this case</li>
        </ul>
      </section>
      <Help>VIEW AS AGENT. A preview built from agent-visible fields only. Use it to check that no answer leaks into the task.</Help>
    </div>
  );
}
