'use client';

import { useState } from 'react';
import { Button, LongTextBox, Message, TextBox, type C1ProjectWording } from '@praxis/screen-parts';
import type { ScreenView } from '@/components/templates/v4-screens';
import { mutate } from '@/lib/client-api';

export type WordingView = ScreenView & { revision: number; wording?: C1ProjectWording };
type Words = C1ProjectWording['fields'][number];
type Edit = { field: string; label: string; help: string; help_steps: string; examples: string; placeholder: string };

const toEdit = (field: string, words?: Words): Edit => ({
  field, label: words?.label ?? '', help: words?.help ?? '', help_steps: words?.help_steps?.join('\n') ?? '',
  examples: words?.examples?.join('\n') ?? '', placeholder: words?.placeholder ?? '',
});
const lines = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);
const toWords = ({ field, label, help, help_steps, examples, placeholder }: Edit) => ({
  field, label: label.trim() || undefined, help: help.trim() || undefined,
  help_steps: lines(help_steps).length ? lines(help_steps) : undefined,
  examples: lines(examples).length ? lines(examples) : undefined,
  placeholder: placeholder.trim() || undefined,
});

export function V4ScreenWording({ id, view }: { id: string; view: WordingView }) {
  const definition = view.current?.definition;
  const [revision, setRevision] = useState(view.revision);
  const [fields, setFields] = useState(() => (definition?.fields ?? []).map(({ field }) => toEdit(field, view.wording?.fields.find((words) => words.field === field))));
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!definition || view.fit.length) return <Message kind="information" title="No screen wording is available for this definition." />;
  const update = (field: string, key: Exclude<keyof Edit, 'field'>, value: string) => {
    setFields((items) => items.map((item) => item.field === field ? { ...item, [key]: value } : item));
    setSaved(false);
  };

  async function save() {
    if (!definition || pending) return;
    setPending(true);
    setError(null);
    const wording: C1ProjectWording = {
      schema_version: 'adi.utility.project-wording.v1', project: { id },
      definition: { template: definition.template, screen: definition.screen, version: definition.version },
      fields: fields.map(toWords).filter(({ field: _field, ...words }) => Object.values(words).some(Boolean)),
    };
    const result = await mutate<{ revision: number }>('PUT', `/projects/${id}/screen-wording/${definition.screen}`, { wording, expectedRevision: revision });
    setPending(false);
    if (result.data) { setRevision(result.data.revision); setSaved(true); }
    else setError(result.error);
  }

  return <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    {error && <Message kind="error" title={error} />}
    {saved && <Message kind="information" title="Screen wording saved." />}
    {fields.map((words, i) => {
      const placement = definition.fields[i]!;
      const base = `${definition.screen}-${words.field}`;
      return <fieldset key={words.field} className="card grid gap-3 p-4" disabled={pending}>
        <legend>{placement.label}</legend>
        <TextBox id={`${base}-label`} label="Label" value={words.label} onChange={(value) => update(words.field, 'label', value)} />
        <LongTextBox id={`${base}-help`} label="Help text" value={words.help} onChange={(value) => update(words.field, 'help', value)} />
        <LongTextBox id={`${base}-steps`} label="Help steps" help="One step per line." value={words.help_steps} onChange={(value) => update(words.field, 'help_steps', value)} />
        <LongTextBox id={`${base}-examples`} label="Examples" help="One example per line." value={words.examples} onChange={(value) => update(words.field, 'examples', value)} />
        <TextBox id={`${base}-placeholder`} label="Placeholder text" value={words.placeholder} onChange={(value) => update(words.field, 'placeholder', value)} />
      </fieldset>;
    })}
    {fields.length > 0 && <Button type="submit" look="main" className="justify-self-start" disabled={pending}>Save wording</Button>}
  </form>;
}
