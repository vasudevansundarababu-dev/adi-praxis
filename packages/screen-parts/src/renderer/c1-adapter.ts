/**
 * THE ONE FILE that knows the shared contracts of task C1 (adi-BenchmarkUtil, `contracts/schemas/shared/`):
 * `screen-definition.v1`, `project-wording.v1` and the `field` of `template.v4`. Aligned to commit f575b09 of
 * branch automation/c1-shared-contracts. It checks what the JSON Schema alone cannot, turns each record into the
 * renderer's own shape, and refuses, with the reason, anything that does not fit.
 */
import { Refused } from '../controls/control-for';
import type { ProjectWording, ScreenDefinition, TemplateField } from './definition';

/** C1 `screen-definition.v1`. */
export interface C1ScreenDefinition {
  schema_version: 'adi.utility.screen-definition.v1';
  template: { key: string; version: number };
  screen: 'sme_task' | 'project_setup';
  version: number;
  default: boolean;
  approved?: { by: { name: string; email: string }; at: string };
  tabs: Array<{ id: string; label: string; what_to_do: string; group?: C1Group }>;
  fields: Array<{ field: string; tab: string; order: number; label: string; help?: string; examples?: string[] }>;
}
/** C1 `project-wording.v1`. */
export interface C1ProjectWording {
  schema_version: 'adi.utility.project-wording.v1';
  project: { id: string };
  definition: { template: { key: string; version: number }; screen: 'sme_task' | 'project_setup'; version: number };
  fields: Array<{ field: string; label?: string; help?: string; help_steps?: string[]; examples?: string[]; placeholder?: string }>;
}
/** C1 `template.v4`, `$defs/field`. */
export interface C1TemplateField {
  id: string;
  kind: string;
  required: boolean;
  choices?: string[];
  parts?: C1TemplateField[];
  refers_to?: { kind: 'step' | 'case_kind' | 'decision' | 'review' | 'setup_need'; need?: string };
}
export type C1Group = (typeof GROUPS)[number];

/** The four tab groups of the SME task screen, in their fixed order, and how a person reads each. */
export const GROUPS = ['understand', 'author', 'how_it_is_scored', 'check_and_submit'] as const;
export const GROUP_WORDS: Record<C1Group, string> = { understand: 'Understand', author: 'Author', how_it_is_scored: 'How it is scored', check_and_submit: 'Check and submit' };

const ID = /^[a-z][a-z0-9_]*$/;
const WHEN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$/;
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const whole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1;
const refuse = (why: string): never => { throw new Refused(`The screen definition is refused: ${why}`); };

/** Reads a C1 screen definition. Checks the contract's rules, including those its schema states only in words. */
export function fromC1Definition(d: C1ScreenDefinition): ScreenDefinition {
  if (!d || d.schema_version !== 'adi.utility.screen-definition.v1') refuse('it is not a screen definition of version 1.');
  if (!d.template || !text(d.template.key) || !whole(d.template.version)) refuse('it does not say which template key and version it fits.');
  if (d.screen !== 'sme_task' && d.screen !== 'project_setup') refuse(`"${String(d.screen)}" is not one of the two screens.`);
  if (!whole(d.version)) refuse('its own version must be a whole number from 1.');
  if (typeof d.default !== 'boolean') refuse('it does not say whether it is the default.');
  if (!d.default && !(d.approved && text(d.approved.by?.name) && text(d.approved.by?.email) && WHEN.test(String(d.approved.at)))) refuse('a definition that is not the default must say who approved it (name and email) and when, with its time zone.');
  if (!Array.isArray(d.tabs) || d.tabs.length === 0) refuse('it has no tabs.');
  const tabIds = new Set<string>();
  for (const t of d.tabs) {
    if (!ID.test(t.id ?? '') || !text(t.label) || !text(t.what_to_do)) refuse('every tab needs an id, a label and its one line of what to do.');
    if (tabIds.has(t.id)) refuse(`the tab "${t.id}" is given twice.`);
    tabIds.add(t.id);
  }
  if (d.screen === 'sme_task') {
    for (const t of d.tabs) if (!GROUPS.includes(t.group as C1Group)) refuse(`the tab "${t.id}" is not in one of the four tab groups.`);
    const order = d.tabs.map((t) => GROUPS.indexOf(t.group as C1Group));
    for (const g of GROUPS) if (!d.tabs.some((t) => t.group === g)) refuse(`the tab group "${GROUP_WORDS[g]}" has no tab.`);
    if (order.some((g, i) => i > 0 && g < order[i - 1]!)) refuse('the tab groups are not in their fixed order: Understand, Author, How it is scored, Check and submit.');
  } else if (d.tabs.some((t) => t.group !== undefined)) refuse('Project Setup has no tab groups.');
  if (!Array.isArray(d.fields)) refuse('it has no list of fields.');
  for (const f of d.fields) {
    if (!ID.test(f.field ?? '') || !ID.test(f.tab ?? '') || !whole(f.order) || !text(f.label)) refuse('every field needs its id, its tab, its order (from 1) and its label.');
    if (!tabIds.has(f.tab)) refuse(`the field "${f.field}" is on the tab "${f.tab}", which the definition does not have.`);
  }
  return {
    template: { key: d.template.key, version: d.template.version },
    screen: d.screen,
    version: d.version,
    isDefault: d.default,
    approved: d.approved ? { by: d.approved.by.name, at: d.approved.at } : undefined,
    tabs: d.tabs.map((t) => ({ id: t.id, label: t.label, line: t.what_to_do, group: t.group ? GROUP_WORDS[t.group] : undefined })),
    fields: d.fields.map((f) => ({ fieldId: f.field, tab: f.tab, order: f.order, label: f.label, help: f.help, examples: f.examples })),
  };
}

/** Reads a C1 project wording, and refuses it if it was written for another definition or names a field the definition does not have. */
export function fromC1Wording(w: C1ProjectWording, d: C1ScreenDefinition): ProjectWording {
  const no = (why: string): never => { throw new Refused(`The project wording is refused: ${why}`); };
  if (!w || w.schema_version !== 'adi.utility.project-wording.v1') no('it is not a project wording of version 1.');
  if (!w.project || !text(w.project.id)) no('it does not name its project.');
  const at = w.definition;
  if (!at || at.template?.key !== d.template.key || at.template?.version !== d.template.version || at.screen !== d.screen || at.version !== d.version) no(`it was written for ${at?.template?.key ?? '?'} version ${at?.template?.version ?? '?'}, screen ${at?.screen ?? '?'}, definition version ${at?.version ?? '?'}, not for the definition being drawn.`);
  const placed = new Set(d.fields.map((f) => f.field));
  const out: ProjectWording = {};
  for (const f of w.fields ?? []) {
    if (!placed.has(f.field)) no(`it names "${f.field}", which the definition does not have.`);
    if (out[f.field]) no(`it gives wording for "${f.field}" twice.`);
    const words = { label: f.label, help: f.help, helpSteps: f.help_steps, examples: f.examples, placeholder: f.placeholder };
    if (Object.values(words).every((v) => v === undefined)) no(`the entry for "${f.field}" changes nothing.`);
    out[f.field] = words;
  }
  return out;
}

/** The words a person reads for a choice: the contract stores choices as words already. */
const choicesOf = (choices?: string[]) => choices?.map((c) => ({ value: c, label: c }));

/** Reads a template's fields. A reference keeps its kind; what may be picked comes from the product. */
export function fromC1Fields(fields: C1TemplateField[]): TemplateField[] {
  return fields.map((f) => ({ id: f.id, kind: f.kind, required: f.required, choices: choicesOf(f.choices), parts: f.parts ? fromC1Fields(f.parts) : undefined }));
}

/** The three together, as the renderer reads them. */
export function fromC1(input: { definition: C1ScreenDefinition; fields: C1TemplateField[]; wording?: C1ProjectWording }) {
  return { definition: fromC1Definition(input.definition), fields: fromC1Fields(input.fields), wording: input.wording ? fromC1Wording(input.wording, input.definition) : undefined };
}
