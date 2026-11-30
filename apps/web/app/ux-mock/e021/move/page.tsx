import { PROJECT } from '../data';
import { Back, Help, Pill, Table, Td } from '../ui';

const ROWS = [
  { section: 'Profiles', kind: 'profile', level: 'Project', change: 'Unchanged', effect: 'Content and confirmations carried forward', tone: 'success' },
  { section: 'Rules', kind: 'rules', level: 'Project', change: 'Unchanged', effect: 'Library revision 3 carried forward', tone: 'success' },
  { section: 'SOPs', kind: 'sop', level: 'Project', change: 'Unchanged', effect: '5 SOPs and approvals carried forward', tone: 'success' },
  { section: 'Environment and data', kind: 'environment', level: 'Project', change: 'Unchanged', effect: 'Bindings carried forward', tone: 'success' },
  { section: 'Rubric defaults', kind: 'rubric', level: 'Project', change: 'Removed', effect: 'Kept read-only in the history; tasks keep their own rubrics', tone: 'info' },
  { section: 'Scenario, Facts, SOPs, Decision points, Test cases, Rubric', kind: 'task …', level: 'Task', change: 'Unchanged', effect: '3 tasks carried forward; no SME rework', tone: 'success' },
  { section: 'Handoffs', kind: 'handoffs', level: 'Task', change: 'New', effect: 'Starts empty; blocks each task’s Submit until filled', tone: 'warning' },
] as const;

export default function MoveMock() {
  return (
    <div>
      <Back />
      <h1 className="mt-2 text-2xl font-semibold">Move to the newer version</h1>
      <p className="mt-1 max-w-3xl text-sm text-fg-muted">
        {PROJECT.name} is on {PROJECT.template.name}, version {PROJECT.template.version}. Version {PROJECT.template.newer} was released in Studio on 2026-12-02. Content moves by section key and kind; nothing is deleted.
      </p>
      <section className="card mt-6 p-4">
        <h2 className="text-lg font-semibold">What changes</h2>
        <Table head={['Section', 'Kind', 'Level', `Version ${PROJECT.template.version} → ${PROJECT.template.newer}`, 'What happens']}>
          {ROWS.map((r) => (
            <tr key={r.section} className="border-t border-line">
              <Td>{r.section}</Td>
              <Td mono>{r.kind}</Td>
              <Td>{r.level}</Td>
              <Td><Pill tone={r.tone}>{r.change}</Pill></Td>
              <Td>{r.effect}</Td>
            </tr>
          ))}
        </Table>
      </section>
      <section className="card mt-4 p-4 text-sm">
        <h2 className="text-lg font-semibold">After the move</h2>
        <ul className="mt-1 list-disc pl-5">
          <li>Approved tasks and exports stay as they are, on version {PROJECT.template.version}.</li>
          <li>3 draft tasks need their new Handoffs section before they can be submitted.</li>
          <li>The project stays ready for setup: no project-level section is new.</li>
        </ul>
        <div className="mt-4 flex flex-wrap gap-2">
          <button className="btn btn-primary" type="button">Move to version {PROJECT.template.newer}</button>
          <button className="btn btn-secondary" type="button">Stay on version {PROJECT.template.version}</button>
        </div>
        <p className="mt-2 text-xs text-fg-muted">PM or Admin. Recorded in the project history.</p>
      </section>
      <Help>MOVE TO THE NEWER VERSION. Brings the project onto a newer release of its template. Unchanged sections keep their content and approvals; a new section starts empty; a removed one is kept read-only.</Help>
    </div>
  );
}
