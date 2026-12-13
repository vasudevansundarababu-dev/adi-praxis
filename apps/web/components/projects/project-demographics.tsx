'use client';

import { PROJECT_DEMOGRAPHIC_KINDS, ProjectDemographics, type ProjectDemographic, type ProjectDemographicsView } from '@praxis/shared';
import { Button, LongTextBox, PickList, TextBox } from '@praxis/screen-parts';
import { useState } from 'react';
import { mutate } from '@/lib/client-api';

const kindLabels: Record<ProjectDemographic['kind'], string> = {
  short_text: 'Short text', long_text: 'Long text', number: 'Number', yes_no: 'Yes or no', date: 'Date',
};

export function ProjectDemographicsFields({ criteria, onChange }: {
  criteria: ProjectDemographic[];
  onChange: (criteria: ProjectDemographic[]) => void;
}) {
  function change(id: string, patch: Partial<ProjectDemographic>) {
    onChange(criteria.map((item) => item.id === id ? { ...item, ...patch } : item));
  }

  return <div className="space-y-3">
    <p className="text-sm text-fg-muted">Project-defined criteria are marked Not assessed for manual review.</p>
    {criteria.map((item, index) => <fieldset key={item.id} className="space-y-2 rounded-md border border-line p-3">
      <legend className="sr-only">Project demographic {index + 1}</legend>
      <TextBox id={`${item.id}-label`} label="Label" required limit={100} value={item.label} onChange={(label) => change(item.id, { label })} />
      <LongTextBox id={`${item.id}-requirement`} label="What it asks or requires" required limit={500} value={item.requirement}
        onChange={(requirement) => change(item.id, { requirement })} />
      <div className="grid gap-2 sm:grid-cols-2">
        <PickList id={`${item.id}-priority`} label="Priority" value={item.required ? 'required' : 'preferred'}
          choices={[{ value: 'required', label: 'Required' }, { value: 'preferred', label: 'Preferred' }]}
          onChange={(value) => change(item.id, { required: value === 'required' })} />
        <PickList id={`${item.id}-kind`} label="Value kind" value={item.kind}
          choices={PROJECT_DEMOGRAPHIC_KINDS.map((kind) => ({ value: kind, label: kindLabels[kind] }))}
          onChange={(value) => {
            const kind = PROJECT_DEMOGRAPHIC_KINDS.find((candidate) => candidate === value);
            if (kind) change(item.id, { kind });
          }} />
      </div>
      <Button look="quiet" onClick={() => onChange(criteria.filter((row) => row.id !== item.id))}>Remove criterion</Button>
    </fieldset>)}
    <Button disabled={criteria.length >= 50} onClick={() => onChange([
      ...criteria, { id: crypto.randomUUID(), label: '', requirement: '', required: true, kind: 'short_text' },
    ])}>Add project demographic</Button>
  </div>;
}

export function ProjectDemographicsEditor({ id, initial }: { id: string; initial: ProjectDemographicsView }) {
  const [saved, setSaved] = useState(initial);
  const [criteria, setCriteria] = useState(initial.criteria);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  async function save() {
    setPending(true);
    const result = await mutate<ProjectDemographicsView>('PUT', `/projects/${id}/demographics`, { expectedRevision: saved.revision, criteria });
    if (result.data) {
      setSaved(result.data);
      setCriteria(result.data.criteria);
      setMessage({ text: 'Demographics saved.' });
    } else setMessage({ text: result.error ?? 'Could not save demographics.', error: true });
    setPending(false);
  }

  return <section aria-label="Project demographics" className="card space-y-3 p-4">
    <h2 className="font-semibold">Project demographics</h2>
    {saved.editable ? <>
      <fieldset disabled={pending}><ProjectDemographicsFields criteria={criteria} onChange={setCriteria} /></fieldset>
      <Button disabled={pending || !ProjectDemographics.safeParse(criteria).success || JSON.stringify(criteria) === JSON.stringify(saved.criteria)} onClick={save}>Save demographics</Button>
    </> : criteria.length ? <ul className="list-disc pl-5 text-sm">{criteria.map((row) => <li key={row.id}>
      {row.label} ({row.required ? 'required' : 'preferred'}, {kindLabels[row.kind]}). {row.requirement} · Not assessed
    </li>)}</ul> : <p className="text-sm text-fg-muted">No project-defined criteria.</p>}
    {message && <p role={message.error ? 'alert' : 'status'} className="text-sm">{message.text}</p>}
  </section>;
}
