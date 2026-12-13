import type { C1TemplateField } from '@praxis/screen-parts/definition';

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const date = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const time = (value: unknown) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

export function entryProblems(fields: C1TemplateField[], values: Record<string, unknown>): string[] {
  const byId = new Map(fields.map((field) => [field.id, field]));
  return Object.entries(values).flatMap(([id, value]) => {
    const field = byId.get(id);
    if (!field) return [`The template does not have field "${id}".`];
    return validValue(field, value) ? [] : [`The value for "${id}" does not match its field kind.`];
  });
}

function validValue(field: C1TemplateField, value: unknown): boolean {
  // An incomplete draft may leave required fields blank.
  if (value === '' || value === null) return true;
  switch (field.kind) {
    case 'short_text':
    case 'long_text':
    case 'reference':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' ? Number.isFinite(value)
        : typeof value === 'string' && /^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) && Number.isFinite(Number(value));
    case 'yes_no':
      return typeof value === 'boolean';
    case 'date':
      return date(value);
    case 'time':
    case 'date_time':
      return record(value) && Object.keys(value).every((key) => ['date', 'time', 'zone'].includes(key)) &&
        (value.time === undefined || time(value.time)) &&
        (field.kind === 'date_time' ? value.date === undefined || date(value.date) : value.date === undefined) &&
        typeof value.zone === 'string' && Boolean(value.zone.trim());
    case 'one_of':
      return typeof value === 'string' && Boolean(field.choices?.includes(value));
    case 'several_of':
      return Array.isArray(value) && value.every((item) => typeof item === 'string' && field.choices?.includes(item));
    case 'list':
      return Array.isArray(value) && value.every((item) => record(item) && !entryProblems(field.parts ?? [], item).length);
    case 'record':
      return record(value) && !entryProblems(field.parts ?? [], value).length;
    case 'document':
      return typeof value === 'string' || (Array.isArray(value) && value.every((item) => typeof item === 'string'));
    default:
      return false;
  }
}

export function taskScreenEntries(drafting: unknown): Record<string, unknown> {
  return record(drafting) && record(drafting.screenEntries) ? drafting.screenEntries : {};
}
