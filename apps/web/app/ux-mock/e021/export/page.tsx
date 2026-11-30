import { Back, Field, Help, Pill, Table, Td, TemplateBadge } from '../ui';
import { PROJECT } from '../data';

export default function ExportTargetMock() {
  return (
    <div>
      <Back />
      <h1 className="mt-2 text-2xl font-semibold">Export to the RL Gym</h1>
      <TemplateBadge />
      <section className="card mt-6 p-4">
        <h2 className="text-lg font-semibold">This project’s export target</h2>
        <p className="text-sm text-fg-muted">Each project sends its approved tasks to its own RL Gym workspace. Other projects are not affected.</p>
        <div className="mt-3 grid gap-4 md:grid-cols-3">
          <Field label="RL Gym workspace *" hint="The workspace’s short name in the RL Gym"><input className="input w-full font-mono" defaultValue="next-bank-aml-pilot" /></Field>
          <Field label="RL Gym project" hint="Filled in by the first receipt"><input className="input w-full font-mono" defaultValue="prj_7f3a2c" disabled /></Field>
          <Field label="Connection"><span className="flex items-center gap-2"><Pill tone="success">Checked 2026-11-30 12:05</Pill><button className="btn btn-secondary" type="button">Check again</button></span></Field>
        </div>
        <p className="mt-3 text-xs text-fg-muted">Changing the workspace applies to the next export only. Earlier receipts keep their workspace.</p>
        <button className="btn btn-secondary mt-2" type="button">Save target</button>
      </section>
      <section className="card mt-4 p-4">
        <h2 className="text-lg font-semibold">What the export carries</h2>
        <ul className="mt-1 list-disc pl-5 text-sm">
          <li>Template {PROJECT.template.name}, version {PROJECT.template.version}</li>
          <li>Library revision 3 (14 rules, 4 SOPs) · Profiles NB-IN v1, NB-US v1</li>
          <li>Environment 1.2 · Dataset 5</li>
          <li>Each task with its cases, hidden keys and rubric</li>
        </ul>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button className="btn btn-primary" type="button">Export 2 approved tasks</button>
          <span className="text-sm text-fg-muted">to next-bank-aml-pilot</span>
        </div>
      </section>
      <section className="card mt-4 p-4">
        <h2 className="text-lg font-semibold">Receipts</h2>
        <Table head={['Export', 'Sent', 'Workspace', 'Tasks', 'RL Gym receipt']}>
          <tr className="border-t border-line"><Td mono>exp-0003</Td><Td>2026-11-30 12:10 by Ana (PM)</Td><Td mono>next-bank-aml-pilot</Td><Td>A1, A2</Td><Td><Pill tone="success">Received</Pill></Td></tr>
        </Table>
      </section>
      <Help>EXPORT TARGET. The RL Gym workspace this project exports to, set per project by a PM or Admin. It replaces the single setting every project shared.</Help>
    </div>
  );
}
