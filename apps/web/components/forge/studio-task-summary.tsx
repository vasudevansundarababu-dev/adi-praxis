import Link from 'next/link';
import { ShortHash } from '@/components/hash';
import type { ForgeTaskView } from './task-page';

type Authored = {
  title?: string;
  scenario?: string;
  type_sections?: { type: string; recognise: string; decision_rule: string }[];
  procedure_rows?: { check: string; clause: string; needs_first: string[]; result_type: string }[];
};

export function StudioProcedure({ output }: { output: Record<string, unknown> | null }) {
  const authored = output as Authored | null;
  return (
    <div className="space-y-3">
      {authored?.scenario && <p className="whitespace-pre-wrap text-sm">{authored.scenario}</p>}
      {!!authored?.type_sections?.length && (
        <div>
          <h3 className="font-medium">Type sections</h3>
          <dl className="space-y-2 text-sm">
            {authored.type_sections.map((row) => <div key={row.type}><dt className="font-medium">{row.type}</dt><dd>{row.recognise}</dd><dd>{row.decision_rule}</dd></div>)}
          </dl>
        </div>
      )}
      {!!authored?.procedure_rows?.length && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="mb-1 text-left font-medium">Procedure checks</caption>
            <thead><tr><th scope="col">Check</th><th scope="col">Clause</th><th scope="col">Needs first</th><th scope="col">Result type</th></tr></thead>
            <tbody>{authored.procedure_rows.map((row) => (
              <tr key={row.check} className="border-t border-line"><td className="py-2">{row.check}</td><td>{row.clause}</td><td>{row.needs_first.join(', ') || 'None'}</td><td>{row.result_type}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function StudioTaskSummary({ task }: { task: ForgeTaskView }) {
  return (
    <section className="card mb-4 space-y-3 p-4" aria-labelledby="studio-task-title">
      <h2 id="studio-task-title" className="text-lg font-semibold">{(task.output as Authored | null)?.title ?? 'Studio task'}</h2>
      <StudioProcedure output={task.output} />
      <div className="text-sm">
        <h3 className="font-medium">Policy snapshot</h3>
        {task.policySnapshot ? <p>Revision {task.policySnapshot.version} · <ShortHash value={task.policySnapshot.digest} label="policy snapshot digest" /></p> : <p>Awaiting a published policy and submission.</p>}
      </div>
      <div className="text-sm">
        <h3 className="font-medium">Revision chain</h3>
        {task.versions.length ? (
          <ol>{task.versions.map((version) => (
            <li key={version.version}>r{version.version} · {version.submittedAt.slice(0, 10)} {version.sha256 && <ShortHash value={version.sha256} label="submission SHA-256" />}</li>
          ))}</ol>
        ) : <p>No revisions submitted.</p>}
      </div>
      {task.studioReceipt && <p className="text-sm">Studio validation receipt <ShortHash value={task.studioReceipt.receipt_sha256} label="validation receipt SHA-256" /></p>}
      <Link href={`/review/tasks/${task.taskId}`} className="text-sm text-link hover:underline">Admin review and computed truth</Link>
    </section>
  );
}
