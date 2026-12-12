'use client';

import { useState, type ReactNode } from 'react';
import { ChoiceRadio, MultiChoice, PickList, YesNo } from '../controls/choices';
import { controlFor } from '../controls/control-for';
import { DatePicker, TimeField } from '../controls/date-time';
import { SearchablePickList } from '../controls/searchable';
import { LongTextBox, NumberBox, TextBox } from '../controls/text';
import { formatDate } from '../format';
import { DocumentLibrary, type LibraryDocument } from '../widgets/document-library';
import { Form, FormGroup, SaveSubmit, useAskBeforeLeaving, type FormState } from '../widgets/form';
import { ErrorSummary, Message, type FieldError } from '../widgets/message';
import { PickFromList, type Existing } from '../widgets/pick-from-list';
import { TableWithRowForm } from '../widgets/table-with-row-form';
import type { Row } from '../widgets/table-logic';
import { Tabs, type TabItem } from '../widgets/tabs';
import { Button } from '../ui';
import { checkScreen } from './check';
import type { Entered, PlacedField, ProjectWording, ScreenDefinition, TemplateField } from './definition';

export interface ScreenRendererProps {
  definition: ScreenDefinition;
  /** The template's fields with their kinds. */
  fields: TemplateField[];
  /** The project's own wording, where it adjusted any. */
  wording?: ProjectWording;
  /** What has been entered, by field id. */
  entered: Entered;
  onEnter: (fieldId: string, value: unknown) => void;
  /** Errors by field id, in plain words. */
  errors?: Record<string, string>;
  /** Field ids whose value the AI filled in and the person has not yet accepted. */
  proposed?: string[];
  onAccept?: (fieldId: string) => void;
  /** The project's time zone. Every time is shown with it. */
  zone: string;
  /** For "a reference to something that exists": what may be picked, by field id. */
  existing?: Record<string, Existing[]>;
  /** For "a document": the documents held, by field id, and how to open the upload. */
  documents?: Record<string, LibraryDocument[]>;
  onUpload?: (fieldId: string) => void;
  state: FormState;
  savedAt?: string;
  savedBy?: string;
  notReached?: boolean;
  onSave: () => void;
  onSubmit: () => void;
  submitWord?: string;
  submitWillDo?: string;
  /** A reason Submit is off, beyond errors and missing required fields, which the renderer works out itself. */
  submitOffReason?: string;
  /** The tab shown. The renderer keeps its own when this is left out. */
  tab?: string;
  onTab?: (tab: string) => void;
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every(isEmpty));

/** A value as words, for a table cell or a read-only line. Never raw JSON. */
export function asWords(field: TemplateField, value: unknown): string {
  if (isEmpty(value)) return '';
  const label = (v: unknown) => field.choices?.find((c) => c.value === v)?.label ?? String(v);
  if (field.kind === 'yes_no') return value ? 'Yes' : 'No';
  if (field.kind === 'date') return formatDate(String(value));
  if (field.kind === 'one_of') return label(value);
  if (field.kind === 'several_of' && Array.isArray(value)) return value.map(label).join(', ');
  if (field.kind === 'number') return `${String(value)}${field.unit ? ` ${field.unit}` : ''}`;
  if (Array.isArray(value)) return `${value.length} ${value.length === 1 ? 'entry' : 'entries'}`;
  if (typeof value === 'object') return (field.parts ?? []).map((p) => asWords(p, (value as Record<string, unknown>)[p.id])).filter(Boolean).join(', ');
  return String(value);
}

/** Each tab's mark, worked out from what is entered and what is wrong. */
export function tabMarks(definition: ScreenDefinition, fields: TemplateField[], entered: Entered, errors: Record<string, string> = {}): TabItem[] {
  const byId = new Map(fields.map((f) => [f.id, f]));
  return definition.tabs.map((t) => {
    const on = definition.fields.filter((p) => p.tab === t.id);
    const errorCount = on.filter((p) => errors[p.fieldId]).length;
    if (on.length === 0) return { id: t.id, label: t.label, group: t.group, mark: 'read_only' as const };
    if (errorCount) return { id: t.id, label: t.label, group: t.group, mark: 'errors' as const, errorCount };
    const required = on.filter((p) => byId.get(p.fieldId)?.required);
    const anything = on.some((p) => !isEmpty(entered[p.fieldId]));
    const complete = required.every((p) => !isEmpty(entered[p.fieldId])) && (required.length > 0 || anything);
    return { id: t.id, label: t.label, group: t.group, mark: complete ? ('complete' as const) : ('untouched' as const) };
  });
}

interface DrawOne {
  field: TemplateField;
  id: string;
  label: string;
  help?: string;
  example?: string;
  value: unknown;
  onChange: (value: unknown) => void;
  error?: string;
  proposed?: boolean;
  onAccept?: () => void;
  zone: string;
}

/** One single-valued field, drawn by the control its kind decides. */
function drawControl(d: DrawOne): ReactNode {
  const { field } = d;
  const common = { id: d.id, label: d.label, help: d.help, example: d.example, required: field.required, error: d.error, proposed: d.proposed, onAccept: d.onAccept };
  const text = typeof d.value === 'string' ? d.value : d.value === undefined || d.value === null ? '' : String(d.value);
  const many = Array.isArray(d.value) ? (d.value as string[]) : [];
  const choices = field.choices ?? [];
  switch (controlFor(field.kind, choices.length)) {
    case 'text_box': return <TextBox key={d.id} {...common} value={text} limit={field.limit} onChange={d.onChange} />;
    case 'long_text_box': return <LongTextBox key={d.id} {...common} value={text} limit={field.limit} onChange={d.onChange} />;
    case 'number_box': return <NumberBox key={d.id} {...common} value={text} unit={field.unit} min={field.min} max={field.max} decimals={field.decimals} onChange={d.onChange} />;
    case 'date_picker': return <DatePicker key={d.id} {...common} value={text} earliest={field.earliest} latest={field.latest} onChange={d.onChange} />;
    case 'time': return <TimeField key={d.id} {...common} value={text} zone={d.zone} onChange={d.onChange} />;
    case 'date_picker_and_time': {
      const v = (d.value ?? {}) as { date?: string; time?: string };
      return (
        <FormGroup key={d.id} heading={d.label} help={d.help}>
          <DatePicker {...common} id={`${d.id}.date`} label="Date" help={undefined} value={v.date ?? ''} earliest={field.earliest} latest={field.latest} onChange={(date) => d.onChange({ ...v, date })} />
          <TimeField {...common} id={`${d.id}.time`} label="Time" help={undefined} error={undefined} value={v.time ?? ''} zone={d.zone} onChange={(time) => d.onChange({ ...v, time })} />
        </FormGroup>
      );
    }
    case 'choice_radio': return <ChoiceRadio key={d.id} {...common} choices={choices} value={text || field.defaultValue || ''} onChange={d.onChange} />;
    case 'pick_list': return <PickList key={d.id} {...common} choices={choices} value={text} onChange={d.onChange} />;
    case 'searchable_pick_list': return <SearchablePickList key={d.id} {...common} choices={choices} value={text ? [text] : []} onChange={(v) => d.onChange(v[0] ?? '')} />;
    case 'multi_choice': return <MultiChoice key={d.id} {...common} choices={choices} value={many} onChange={d.onChange} />;
    case 'searchable_multi_pick': return <SearchablePickList key={d.id} {...common} several choices={choices} value={many} onChange={d.onChange} />;
    case 'yes_no': return <YesNo key={d.id} {...common} value={Boolean(d.value)} onChange={d.onChange} />;
    default: return null;
  }
}

/** A list of values: the Table with row form. Each row is edited in the side panel with the standard controls. */
function ListField(p: { field: TemplateField; placed: PlacedField; label: string; help?: string; value: unknown; onChange: (v: unknown) => void; zone: string; error?: string }) {
  const parts = p.field.parts ?? [];
  const list = Array.isArray(p.value) ? (p.value as Array<Record<string, unknown>>) : [];
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const partLabel = (id: string) => p.placed.parts?.[id]?.label ?? id;
  const rows: Row[] = list.map((item, i) => ({ id: String(i), values: Object.fromEntries(parts.map((part) => [part.id, asWords(part, item[part.id])])) }));
  const open = (i: number | 'new') => { setEditing(i); setDraft(i === 'new' ? {} : { ...(list[i] ?? {}) }); };
  const close = () => setEditing(null);
  const keep = () => {
    p.onChange(editing === 'new' ? [...list, draft] : list.map((item, i) => (i === editing ? draft : item)));
    close();
  };
  const missing = parts.filter((part) => part.required && isEmpty(draft[part.id]));
  return (
    <div data-field={p.placed.fieldId} id={p.placed.fieldId} className="flex min-w-0 flex-col gap-2">
      {p.help ? <p className="font-sans text-sm text-muted">{p.help}</p> : null}
      {p.error ? <p role="alert" className="font-sans text-sm font-semibold text-problem">{p.error}</p> : null}
      <TableWithRowForm
        title={p.label}
        columns={parts.map((part, i) => ({ id: part.id, label: partLabel(part.id), searchable: true, sortable: i === 0 }))}
        rows={rows}
        emptyText={`No ${p.label.toLowerCase()} yet. Add the first one.`}
        addLabel="Add"
        editing={editing === null ? null : editing === 'new' ? 'new' : rows[editing] ?? null}
        onAdd={() => open('new')}
        onEdit={(row) => open(Number(row.id))}
        onClose={close}
        onRemove={(row) => p.onChange(list.filter((_, i) => String(i) !== row.id))}
        rowForm={() => (
          <div className="flex flex-col gap-4">
            {parts.map((part) => drawControl({
              field: part,
              id: `${p.placed.fieldId}.${part.id}`,
              label: partLabel(part.id),
              help: p.placed.parts?.[part.id]?.help,
              example: p.placed.parts?.[part.id]?.examples?.[0],
              value: draft[part.id],
              onChange: (v) => setDraft((dr) => ({ ...dr, [part.id]: v })),
              zone: p.zone,
            }))}
            <div className="flex flex-wrap items-center justify-end gap-3">
              {missing.length ? <span className="font-sans text-sm text-muted">Keep is off: {missing.map((m) => partLabel(m.id)).join(', ')} {missing.length === 1 ? 'is' : 'are'} required.</span> : null}
              <Button onClick={close}>Cancel</Button>
              <Button data-action="keep-row" disabled={missing.length > 0} onClick={keep}>Keep</Button>
            </div>
          </div>
        )}
      />
    </div>
  );
}

/**
 * The one renderer. It draws a screen from a screen definition and the template's fields with their kinds, using
 * only the standard widgets and controls. It refuses, with the reasons, anything the fit check finds. The same
 * definition, fields and entries always give the same screen.
 */
export function ScreenRenderer(p: ScreenRendererProps) {
  const [ownTab, setOwnTab] = useState(p.definition.tabs[0]?.id ?? '');
  useAskBeforeLeaving(p.state === 'unsaved');
  const reasons = checkScreen(p.definition, p.fields, p.wording);
  if (reasons.length) {
    return (
      <Message kind="error" title="This screen cannot be drawn">
        <ul data-refusals className="m-0 flex list-disc flex-col gap-1 pl-5">{reasons.map((r) => <li key={r}>{r}</li>)}</ul>
        <p>Who can fix it: the Authoring Admin, on the template's Screens page.</p>
      </Message>
    );
  }
  const errors = p.errors ?? {};
  const byId = new Map(p.fields.map((f) => [f.id, f]));
  const tab = p.tab ?? ownTab;
  const setTab = (id: string) => { setOwnTab(id); p.onTab?.(id); };
  const tabs = tabMarks(p.definition, p.fields, p.entered, errors);
  const here = p.definition.tabs.find((t) => t.id === tab) ?? p.definition.tabs[0];
  const placedHere = p.definition.fields.filter((f) => f.tab === here?.id).sort((a, b) => a.order - b.order || a.fieldId.localeCompare(b.fieldId));
  const worded = (placed: PlacedField) => {
    const w = p.wording?.[placed.fieldId];
    return { label: w?.label ?? placed.label, help: w?.help ?? placed.help, example: w?.placeholder ?? w?.examples?.[0] ?? placed.examples?.[0] };
  };
  const errorList: FieldError[] = p.definition.fields.filter((f) => errors[f.fieldId]).map((f) => ({ fieldId: f.fieldId, where: worded(f).label, text: errors[f.fieldId] ?? '', tab: f.tab }));
  const missing = p.fields.filter((f) => f.required && isEmpty(p.entered[f.id]));
  const firstMissing = missing[0] ? p.definition.fields.find((f) => f.fieldId === missing[0]!.id) : undefined;
  const submitOff = errorList.length
    ? `${errorList.length === 1 ? '1 error' : `${errorList.length} errors`} to fix`
    : missing.length && firstMissing
      ? `${missing.length === 1 ? `"${worded(firstMissing).label}" is` : `${missing.length} required fields are`} not filled in`
      : p.submitOffReason;
  const bar = (place: 'top' | 'bottom') => (
    <SaveSubmit place={place} state={errorList.length ? 'errors' : p.state} savedAt={p.savedAt} savedBy={p.savedBy} errorCount={errorList.length} notReached={p.notReached} onSave={p.onSave} onSubmit={p.onSubmit} submitWord={p.submitWord} submitWillDo={p.submitWillDo} submitOffReason={submitOff} />
  );

  const singles: ReactNode[] = [];
  const blocks: ReactNode[] = [];
  for (const placed of placedHere) {
    const field = byId.get(placed.fieldId)!;
    const w = worded(placed);
    const value = p.entered[field.id];
    const onChange = (v: unknown) => p.onEnter(field.id, v);
    const kind = controlFor(field.kind, field.choices?.length ?? 0);
    if (kind === 'table_with_row_form') {
      blocks.push(<ListField key={field.id} field={field} placed={placed} label={w.label} help={w.help} value={value} onChange={onChange} zone={p.zone} error={errors[field.id]} />);
    } else if (kind === 'document_library') {
      blocks.push(
        <div key={field.id} data-field={field.id} id={field.id} className="flex min-w-0 flex-col gap-2">
          {w.help ? <p className="font-sans text-sm text-muted">{w.help}</p> : null}
          {errors[field.id] ? <p role="alert" className="font-sans text-sm font-semibold text-problem">{errors[field.id]}</p> : null}
          <DocumentLibrary title={w.label} documents={p.documents?.[field.id] ?? []} emptyText={`No ${w.label.toLowerCase()} yet. Upload the first one.`} onUploadOpen={() => p.onUpload?.(field.id)} />
        </div>,
      );
    } else if (kind === 'pick_from_list') {
      singles.push(<PickFromList key={field.id} id={field.id} label={w.label} help={w.help} required={field.required} error={errors[field.id]} proposed={p.proposed?.includes(field.id)} onAccept={p.onAccept ? () => p.onAccept?.(field.id) : undefined} items={p.existing?.[field.id] ?? []} value={typeof value === 'string' ? value : ''} onChange={onChange} />);
    } else if (kind === 'grouped_fields') {
      const record = (value ?? {}) as Record<string, unknown>;
      singles.push(
        <FormGroup key={field.id} heading={w.label} help={w.help}>
          {(field.parts ?? []).map((part) => drawControl({
            field: part,
            id: `${field.id}.${part.id}`,
            label: placed.parts?.[part.id]?.label ?? part.id,
            help: placed.parts?.[part.id]?.help,
            example: placed.parts?.[part.id]?.examples?.[0],
            value: record[part.id],
            onChange: (v) => onChange({ ...record, [part.id]: v }),
            error: errors[`${field.id}.${part.id}`],
            zone: p.zone,
          }))}
        </FormGroup>,
      );
    } else {
      singles.push(drawControl({ field, id: field.id, label: w.label, help: w.help, example: w.example, value, onChange, error: errors[field.id], proposed: p.proposed?.includes(field.id), onAccept: p.onAccept ? () => p.onAccept?.(field.id) : undefined, zone: p.zone }));
    }
  }

  return (
    <div data-renderer data-screen={p.definition.screen} data-definition-version={p.definition.version} className="flex w-full min-w-0 flex-col gap-4 pb-24 sm:pb-0">
      <ErrorSummary errors={errorList} onGoTo={(e) => { if (e.tab) setTab(e.tab); }} />
      {bar('top')}
      <Tabs label={p.definition.title} tabs={tabs} current={here?.id ?? ''} onSelect={setTab} line={here?.line ?? ''}>
        {singles.length ? <Form title={here?.label ?? p.definition.title} state={p.state} savedAt={p.savedAt} savedBy={p.savedBy}>{singles}</Form> : null}
        {blocks}
        {singles.length === 0 && blocks.length === 0 ? <p className="font-sans text-base text-muted">Nothing to enter on this tab.</p> : null}
      </Tabs>
      {bar('bottom')}
    </div>
  );
}
