'use client';

import {
  Button, ChoiceRadio, ErrorSummary, Form, Message, NumberBox, PickFromList, ReadinessCard, SidePanel, StatusPill, Table, TextBox,
} from '@praxis/screen-parts';
import { sourcedPersonFormProblems, type ForgeTaskRow, type ProjectPersonDto, type SourcedPersonDto } from '@praxis/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { mutate } from '@/lib/client-api';
import {
  assignBody, assignButtons, assignOptions, criteriaLine, fullName, personKey, placesFullNote, requiredWorkersProblem,
  tabHref, taskCodes, taskName, taskStatusLabel, type AssignableData, type AssignablePerson, type AssignmentReadiness,
} from '@/lib/forge-console';
import { UnassessedCriteria } from './assign-screen';
import type { WithoutTask } from './people-tab';

export function AssignmentChecks({ projectId, readiness }: { projectId: string; readiness: AssignmentReadiness }) {
  const setup = tabHref(projectId, 'setup');
  return (
    <>
      {readiness.reason && <Message kind="warning" title={readiness.reason}><Link className="text-action underline" href={setup}>Open Project Setup</Link></Message>}
      <ReadinessCard title="Assignment readiness" lines={[
        { id: 'setup', label: 'Project Setup for the current template version', done: readiness.setupReady, stateWords: readiness.setupReady ? 'Confirmed' : 'Needs confirmation', href: setup },
        { id: 'screen', label: 'Published SME task screen', done: readiness.screenReady, stateWords: readiness.screenReady ? 'Ready' : 'Needs review', href: `${tabHref(projectId, 'wording')}&screen=sme_task` },
      ]} />
    </>
  );
}

const PERSON_FIELDS = [
  { key: 'firstName', label: 'First name' },
  { key: 'lastName', label: 'Last name' },
  { key: 'email', label: 'Email' },
] as const;

export function AddSmeForm({ projectId, onAdded }: { projectId: string; onAdded: (person: SourcedPersonDto) => void }) {
  const [values, setValues] = useState({ firstName: '', lastName: '', email: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const fieldErrors = PERSON_FIELDS.flatMap(({ key, label }) => errors[key] ? [{ fieldId: `add-sme-${key}`, where: label, text: errors[key] }] : []);
  const dirty = Object.values(values).some(Boolean);

  async function add() {
    if (pending) return;
    const body = { ...values, projectId, linkedinUrl: '' };
    const problems = sourcedPersonFormProblems(body);
    setErrors(problems);
    setError(null);
    if (Object.keys(problems).length) return;
    setPending(true);
    const response = await mutate<SourcedPersonDto>('POST', '/sourcing/people', { ...body, linkedinUrl: undefined, role: 'SME' });
    setPending(false);
    if (response.ok && response.data) onAdded(response.data);
    else setError(response.error ?? 'The person could not be added. Try again.');
  }

  return (
    <form onSubmit={(event) => { event.preventDefault(); void add(); }}>
      <ErrorSummary errors={fieldErrors} />
      {error && <Message kind="error" title={error} />}
      <Form title="Person details" state={error || fieldErrors.length ? 'errors' : dirty ? 'unsaved' : 'untouched'} errorCount={fieldErrors.length || undefined}>
        {PERSON_FIELDS.map(({ key, label }) => (
          <TextBox key={key} id={`add-sme-${key}`} label={label} required value={values[key]} error={errors[key]}
            onChange={(value) => {
              setValues((current) => ({ ...current, [key]: value }));
              setErrors((current) => ({ ...current, [key]: '' }));
            }} />
        ))}
        <div><Button type="submit" look="main" disabled={pending}>{pending ? 'Adding…' : 'Add SME'}</Button></div>
      </Form>
    </form>
  );
}

export function V4People({ projectId, readiness, people, withoutTask, tasks }: {
  projectId: string;
  readiness: AssignmentReadiness;
  people: ProjectPersonDto[];
  withoutTask?: WithoutTask;
  tasks: Pick<ForgeTaskRow, 'taskId'>[];
}) {
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<SourcedPersonDto | null>(null);
  const router = useRouter();
  const codes = taskCodes(tasks);
  const unassigned = (withoutTask?.items ?? []).filter(({ sourcedPersonId }) => !people.some((p) => p.sourcedPersonId === sourcedPersonId));
  const rows = [
    ...people.map((person) => ({
      id: person.sourcedPersonId, values: {
        name: fullName(person), email: person.email, role: person.role === 'SME' ? 'SME' : 'Reviewer',
        status: 'Assigned', tasks: person.tasks.map((task) => codes.get(task.taskId) ?? task.label).join(', '),
      },
    })),
    ...unassigned.map((person) => ({
      id: person.sourcedPersonId, values: { name: fullName(person), email: person.email, role: 'SME', status: 'No task', tasks: '' },
    })),
  ];
  const available = new Map(people.map((person) => [person.sourcedPersonId, person]));

  return (
    <section aria-label="Resource assignments" className="grid gap-4">
      <AssignmentChecks projectId={projectId} readiness={readiness} />
      {added && <Message kind="information" title={`${fullName(added)} was added by ${added.submittedBy}.`} />}
      <div className="flex flex-wrap gap-4">
        <Link href={`/projects/${projectId}/assign`} className="text-action underline">Assign people</Link>
        <Link href={`/projects/${projectId}/recruiter`} className="text-action underline">Export to Recruiter</Link>
      </div>
      <Table title="People" rows={rows} emptyText="No one has been added to this project." mainAction={{ label: 'Add SME', onAction: () => setAdding(true) }}
        columns={[
          { id: 'name', label: 'Name', sortable: true, searchable: true }, { id: 'email', label: 'Email', searchable: true },
          { id: 'role', label: 'Role', searchable: true }, { id: 'status', label: 'Status', sortable: true },
          { id: 'tasks', label: 'Tasks', searchable: true },
        ]}
        draw={(row, column) => {
          if (column.id === 'status') return <StatusPill look={row.values.status === 'Assigned' ? 'good' : 'attention'}>{row.values.status}</StatusPill>;
          if (column.id !== 'tasks') return undefined;
          return available.get(row.id)?.tasks.map((task) => (
            <div key={task.taskId}><Link className="text-action underline" href={`/projects/${projectId}/tasks/${task.taskId}/review`}>
              {codes.get(task.taskId) ?? task.label}
            </Link> · {taskStatusLabel(task.status)}</div>
          )) ?? (withoutTask?.openTasks === 0 ? 'No open task left' : 'Waiting for assignment');
        }}
      />
      {adding && <SidePanel title="Add SME" onClose={() => setAdding(false)}>
        <AddSmeForm projectId={projectId} onAdded={(person) => { setAdded(person); setAdding(false); router.refresh(); }} />
      </SidePanel>}
    </section>
  );
}

function WorkerPlaces({ projectId, data }: { projectId: string; data: AssignableData }) {
  const router = useRouter();
  const min = data.minRequiredWorkers ?? 1;
  const initial = String(data.requiredWorkers ?? min);
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const note = placesFullNote(data);

  async function save() {
    if (pending) return;
    const problem = requiredWorkersProblem(value, min);
    if (problem) return setError(problem);
    setPending(true);
    setError(null);
    const result = await mutate('POST', `/projects/${projectId}/required-workers`, { requiredWorkers: Number(value) });
    setPending(false);
    if (!result.ok) setError(result.error);
    else router.refresh();
  }

  return (
    <Form title="SME places" help={`${data.smePlacesUsed} of ${data.requiredWorkers ?? '—'} used.`} state={error ? 'errors' : value === initial ? 'untouched' : 'unsaved'}>
      {note && <Message kind="information" title={note} />}
      {error && <Message kind="error" title={error} />}
      {data.requiredWorkers !== null && (
        <>
          <NumberBox id="required-workers" label="Required workers" min={min} required value={value} onChange={setValue} />
          <div><Button disabled={pending || value === initial} onClick={() => void save()}>Save</Button></div>
        </>
      )}
    </Form>
  );
}

export function AssignTaskForm({ projectId, person, data, codes, onAssigned }: {
  projectId: string; person: AssignablePerson; data: AssignableData; codes: Record<string, string>; onAssigned: () => void;
}) {
  const buttons = assignButtons(data, person);
  const groups = assignOptions(data, person).filter((group) => (group.role === 'SME' ? buttons.sme : buttons.reviewer) && group.tasks.length > 0);
  const [choice, setChoice] = useState('');
  const [taskId, setTask] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const group = groups.length === 1 ? groups[0] : groups.find(({ role }) => role === choice);

  async function assign() {
    if (pending || !group?.tasks.some((task) => task.taskId === taskId)) return;
    setPending(true);
    setError(null);
    const result = await mutate('POST', `/projects/${projectId}/assignments/direct`, assignBody(person, group.role, taskId));
    setPending(false);
    if (!result.ok) setError(result.error);
    else onAssigned();
  }

  return (
    <Form title={fullName(person)} help={person.email} state={error ? 'errors' : taskId ? 'unsaved' : 'untouched'}>
      {error && <Message kind="error" title={error} />}
      {groups.length === 0 && <Message kind="information" title={buttons.smeFull ? 'SME places are full. Raise Required workers before assigning another SME.' : 'There are no available tasks for this person.'} />}
      {groups.length > 1 && <ChoiceRadio id="assignment-role" label="Role" required value={choice}
        choices={groups.map(({ label, role }) => ({ label, value: role }))} onChange={(role) => { setChoice(role); setTask(''); }} />}
      {group && <PickFromList id="assignment-task" label={group.label} required value={taskId} onChange={setTask}
        items={group.tasks.map((task) => ({ id: task.taskId, name: [codes[task.taskId], taskName(task.label)].filter(Boolean).join(' · ') }))} />}
      <div><Button look="main" disabled={!taskId || pending} onClick={() => void assign()}>{pending ? 'Assigning…' : 'Assign task'}</Button></div>
    </Form>
  );
}

export function V4AssignScreen({ projectId, projectName, data, codes }: {
  projectId: string; projectName: string; data: AssignableData & { readiness: AssignmentReadiness }; codes: Record<string, string>;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState('');
  const [assigned, setAssigned] = useState('');
  const person = data.people.find((entry) => personKey(entry) === selected);
  const { readiness } = data;
  const rows = data.people.map((entry) => ({
    id: personKey(entry),
    values: {
      name: fullName(entry), email: entry.email, source: entry.source === 'POOL' ? 'Platform pool' : entry.role === 'REVIEWER' ? 'Reviewer profile' : 'SME profile',
      skills: entry.assessed ? entry.matchingSkills.filter(({ matched }) => matched).map(({ skill }) => skill).join(', ') || 'None stated' : 'Not assessed yet',
      criteria: criteriaLine(entry).join(' · '),
    },
  }));
  return (
    <div className="grid gap-4">
      <Link className="text-action underline" href={tabHref(projectId, 'people')}>← {projectName} · Resource assignments</Link>
      <h1 className="font-display text-2xl font-semibold text-ink">Assign people</h1>
      <AssignmentChecks projectId={projectId} readiness={readiness} />
      {assigned && <Message kind="information" title={`Task assigned to ${assigned}.`} />}
      <UnassessedCriteria criteria={data.criteria} />
      <WorkerPlaces key={data.requiredWorkers} projectId={projectId} data={data} />
      <Table title="Available people" rows={rows} emptyText="Add an SME from Resource assignments or check Sourcing for eligible profiles."
        columns={[
          { id: 'name', label: 'Name', searchable: true, sortable: true }, { id: 'email', label: 'Email', searchable: true },
          { id: 'source', label: 'Profile' }, { id: 'skills', label: 'Matching skills', searchable: true }, { id: 'criteria', label: 'Criteria' },
        ]}
        rowActions={readiness.reason ? undefined : [{ label: 'Choose task', onAction: (row) => setSelected(row.id) }]}
      />
      {person && !readiness.reason && <SidePanel title="Choose task" onClose={() => setSelected('')}>
        <AssignTaskForm key={selected} projectId={projectId} person={person} data={data} codes={codes}
          onAssigned={() => { setAssigned(fullName(person)); setSelected(''); router.refresh(); }} />
      </SidePanel>}
    </div>
  );
}
