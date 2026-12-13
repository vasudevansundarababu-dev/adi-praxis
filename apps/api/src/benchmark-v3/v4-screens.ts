import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020';
import {
  GROUPS, GROUP_WORDS, Refused, checkScreen, fromC1,
  type C1Group, type C1ScreenDefinition, type C1SetupNeed, type C1Template,
} from '@praxis/screen-parts/definition';
import { jcsSha256 } from '../anvil/jcs';

export type Screen = C1ScreenDefinition['screen'];
type Tab = C1ScreenDefinition['tabs'][number];
type Placement = C1ScreenDefinition['fields'][number];
type Stamp = NonNullable<C1ScreenDefinition['approved']>;
type ReviewSource = { templateVersion: number; screenVersion: number; approval: Stamp };
export type FieldReview = { field: string; changed: boolean; removed?: true; inherited?: ReviewSource };
export type ScreenRevision = { definition: C1ScreenDefinition; review: FieldReview[]; inherited?: ReviewSource };

const schema = new Ajv2020({ strict: false }).compile<C1ScreenDefinition>(JSON.parse(readFileSync(
  new URL('../../../../contracts/studio-shared/schemas/shared/screen-definition.v1.schema.json', import.meta.url), 'utf8',
)));
const taskGuidance: Record<C1Group, string> = {
  understand: 'Read the task guidance before you start.',
  author: 'Enter the requested information.',
  how_it_is_scored: 'Review what the task must establish.',
  check_and_submit: 'Check your work before you submit.',
};
const setupTabs = {
  document: ['Documents', 'Add the documents this template needs.'],
  rule: ['Rules', 'Identify the documents and sections for these rules.'],
  queue: ['Queues', 'Identify the queues this template needs.'],
  role: ['Roles', 'Enter the titles used in this project.'],
  accepted_document: ['Accepted documents', 'List the document types this project accepts.'],
  value: ['Values', 'Enter the values this template needs.'],
} satisfies Record<C1SetupNeed['kind'], [string, string]>;
const readable = (id: string) => id.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const declarations = (template: C1Template, screen: Screen) =>
  screen === 'sme_task' ? template.capture ?? [] : template.setup_needs ?? [];

export function screenFit(definition: unknown, template: C1Template): string[] {
  if (!schema(definition)) {
    return (schema.errors ?? []).map((error) => `${error.instancePath || 'Screen definition'} ${error.message}`);
  }
  try {
    const input = fromC1({ definition, template });
    return checkScreen(input.definition, input.fields);
  } catch (error) {
    if (error instanceof Refused) return [error.reason];
    throw error;
  }
}

export function defaultScreen(template: C1Template, screen: Screen): C1ScreenDefinition | null {
  const needs = template.setup_needs ?? [];
  const tabs: Tab[] = screen === 'sme_task'
    ? GROUPS.map((group) => ({ id: group, group, label: GROUP_WORDS[group], what_to_do: taskGuidance[group] }))
    : (Object.keys(setupTabs) as C1SetupNeed['kind'][]).filter((kind) => needs.some((need) => need.kind === kind))
      .map((kind) => ({ id: kind, label: setupTabs[kind][0], what_to_do: setupTabs[kind][1] }));
  if (tabs.length === 0) return null;

  const fields = tabs.flatMap((tab) => {
    const rows = screen === 'sme_task'
      ? (tab.id === 'author' ? template.capture ?? [] : [])
      : needs.filter((need) => need.kind === tab.id);
    return rows.map(({ id }, i) => ({ field: id, tab: tab.id, order: i + 1, label: readable(id) }));
  });
  return { schema_version: 'adi.utility.screen-definition.v1', template: { key: template.template.key, version: template.template.version }, screen, version: 1, default: true, tabs, fields };
}

export function approvalSource(revision: ScreenRevision): ReviewSource | undefined {
  const { definition } = revision;
  if (definition.approved) {
    return { templateVersion: definition.template.version, screenVersion: definition.version, approval: definition.approved };
  }
  return revision.inherited;
}

export function carryScreen(template: C1Template, screen: Screen, prior?: { template: C1Template; revision: ScreenRevision }): ScreenRevision | null {
  const definition = defaultScreen(template, screen);
  if (!definition) return null;
  if (!prior) return { definition, review: definition.fields.map(({ field }) => ({ field, changed: true })) };

  const previous = prior.revision.definition;
  const before = new Map(declarations(prior.template, screen).map((field) => [field.id, field]));
  const after = new Map(declarations(template, screen).map((field) => [field.id, field]));
  const priorTabs = new Map(previous.tabs.map((tab) => [tab.id, tab]));
  const priorFields = new Map(previous.fields.map((field) => [field.field, field]));
  const reviewByField = new Map(prior.revision.review.map((item) => [item.field, item]));
  const source = approvalSource(prior.revision);

  const setupKinds = new Map(previous.fields.flatMap(({ field, tab }) => {
    const kind = (before.get(field) as C1SetupNeed | undefined)?.kind;
    return kind ? [[kind, tab] as const] : [];
  }));
  const tabMapping = new Map(definition.tabs.map((tab) => [tab.id, screen === 'project_setup' ? setupKinds.get(tab.id as C1SetupNeed['kind']) ?? tab.id : tab.id]));
  if (screen === 'sme_task') definition.tabs = previous.tabs;
  else {
    const validTabs = definition.tabs.map((tab) => {
      const id = tabMapping.get(tab.id)!;
      return priorTabs.get(id) ?? { ...tab, id };
    });
    const ids = new Set(validTabs.map((tab) => tab.id));
    if (ids.size === validTabs.length) {
      const priorOrder = previous.tabs.filter((tab) => ids.has(tab.id));
      definition.tabs = [...priorOrder, ...validTabs.filter((tab) => !priorTabs.has(tab.id))];
    } else {
      // A new kind can have the same default tab id as a tab previously renamed for another kind.
      for (const tab of definition.tabs) tabMapping.set(tab.id, tab.id);
    }
  }

  definition.fields = definition.fields.map((field) => {
    const old = priorFields.get(field.field);
    const tab = tabMapping.get(field.tab)!;
    if (!old) return { ...field, tab };
    return { ...old, tab: screen === 'sme_task' ? old.tab : tab };
  });
  definition.fields = definition.tabs.flatMap((tab) => {
    const placements = definition.fields.filter((field) => field.tab === tab.id);
    const priorOrder = (field: Placement) => priorFields.get(field.field)?.tab === tab.id
      ? priorFields.get(field.field)!.order : Number.MAX_SAFE_INTEGER;
    return placements.sort((a, b) => priorOrder(a) - priorOrder(b))
      .map((field, i) => ({ ...field, order: i + 1 }));
  });

  const review: FieldReview[] = [...after].map(([field, now]) => {
    const old = before.get(field);
    const changed = !old || jcsSha256(old) !== jcsSha256(now);
    const inherited = prior.revision.definition.approved ? source : reviewByField.get(field)?.inherited;
    return { field, changed, ...(!changed && inherited ? { inherited } : {}) };
  });
  for (const field of before.keys()) if (!after.has(field)) review.push({ field, changed: true, removed: true });
  const inherited = review.every((item) => !item.changed) ? source : undefined;
  return { definition, review, ...(inherited ? { inherited } : {}) };
}

export function reviewDraft(current: ScreenRevision, draft: C1ScreenDefinition): FieldReview[] {
  const before = new Map(current.definition.fields.map((field) => [field.field, field]));
  const oldTabs = new Map(current.definition.tabs.map((tab) => [tab.id, tab]));
  const newTabs = new Map(draft.tabs.map((tab) => [tab.id, tab]));
  const previousReview = new Map(current.review.map((item) => [item.field, item]));
  const source = approvalSource(current);
  const items: FieldReview[] = draft.fields.map((field) => {
    const old = before.get(field.field);
    const prior = previousReview.get(field.field);
    if (!old || jcsSha256(old) !== jcsSha256(field) ||
        jcsSha256(oldTabs.get(old.tab)) !== jcsSha256(newTabs.get(field.tab))) {
      return { field: field.field, changed: true };
    }
    if (prior?.changed) return prior;
    const inherited = prior?.inherited ?? source;
    return { field: field.field, changed: false, ...(inherited ? { inherited } : {}) };
  });
  const placed = new Set(draft.fields.map((field) => field.field));
  for (const item of current.review) {
    if (!placed.has(item.field)) items.push({ field: item.field, changed: true, removed: true });
  }
  return items;
}
