import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkScreen, fromC1, fromC1Definition, fromC1Fields, fromC1SetupNeeds, fromC1Wording, Refused, ScreenRenderer, type C1ProjectWording, type C1ScreenDefinition, type C1Template } from '../src';
import { mount } from './helpers';

/**
 * The renderer reads task C1's shared contracts through one adapter file. These are C1's own sample files, copied
 * unchanged from adi-BenchmarkUtil, branch automation/c1-shared-contracts, commit 4a68023, `contracts/fixtures/shared/`.
 */
const dir = path.resolve(__dirname, 'fixtures/c1-4a68023');
const read = <T,>(name: string): T => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as T;
const template = read<C1Template>('template.valid.json');
const task = read<C1ScreenDefinition>('sme-task.approved.json');
const setup = read<C1ScreenDefinition>('project-setup.default.json');
const wording = read<C1ProjectWording>('project-wording.valid.json');
const draw = (definition: C1ScreenDefinition, w?: C1ProjectWording) => {
  const input = fromC1({ definition, template, wording: w });
  return { ...input, reasons: checkScreen(input.definition, input.fields, input.wording) };
};

describe('C1 alignment: the renderer reads the shared contracts through one adapter', () => {
  it('reads C1\'s sample SME task screen: what_to_do, the template key and version, the structured approval, the four groups', () => {
    const d = fromC1Definition(task);
    expect(d.template).toEqual({ key: 'sample-procedure', version: 1 });
    expect(d.version).toBe(2);
    expect(d.approved).toEqual({ by: 'Person A', at: '2026-01-05T09:00:00+00:00' });
    expect(d.tabs.map((t) => [t.id, t.line, t.group])).toEqual(task.tabs.map((t) => [t.id, t.what_to_do, { understand: 'Understand', author: 'Author', how_it_is_scored: 'How it is scored', check_and_submit: 'Check and submit' }[t.group!]]));
    expect(d.fields.map((f) => f.fieldId)).toEqual(task.fields.map((f) => f.field));
  });

  it('draws C1\'s sample SME task screen against C1\'s sample template, with C1\'s sample project wording', () => {
    const { definition, fields, wording: w, reasons } = draw(task, wording);
    expect(reasons).toEqual([]);
    const s = mount(<ScreenRenderer definition={definition} fields={fields} wording={w} entered={{}} onEnter={() => undefined} zone="UTC" state="untouched" onSave={() => undefined} onSubmit={() => undefined} tab="rules" />);
    expect(s.one('[data-tab-line]').textContent).toBe('Say which rule each step relies on.');
    const rule = s.one('[data-field="limit_rule_used"]');
    expect(rule.querySelector('label, legend')?.textContent).toContain('Rule our limit check relies on');
    expect([...rule.querySelectorAll('[data-help-steps] li')].map((l) => l.textContent)).toEqual(['Open the rule list', 'Pick the rule that names the limit']);
    expect(s.all('[role="tablist"] [role="tab"]').length).toBe(task.tabs.length);
  });

  it('reads the template\'s fields: the thirteen kind names are the same; choices stored as words', () => {
    const fields = fromC1Fields(template.capture!);
    expect(fields.map((f) => f.kind)).toEqual(template.capture!.map((f) => f.kind));
    const oneOf = fields.find((f) => f.kind === 'one_of')!;
    expect(oneOf.choices!.every((c) => c.value === c.label)).toBe(true);
  });

  it('reads the wording\'s help steps, and refuses wording for another version of the definition', () => {
    expect(fromC1Wording(wording, task).limit_rule_used!.helpSteps).toEqual(['Open the rule list', 'Pick the rule that names the limit']);
    expect(() => fromC1Wording({ ...wording, definition: { ...wording.definition, version: 9 } }, task)).toThrow(/not for the definition being drawn/);
  });

  it('refuses a template that is not the one the definition fits', () => {
    expect(() => fromC1({ definition: task, template: { ...template, template: { key: 'sample-procedure', version: 2 } } })).toThrow(/the template given is sample-procedure version 2/);
  });
});

describe('C1 alignment: every one of C1\'s samples that must be refused is refused, by the adapter or by the renderer\'s fit check', () => {
  const cases = (sub: string) => Object.keys(read<{ cases: Record<string, unknown> }>(`${sub}/expected.json`).cases);
  it.each(cases('screen-definition-invalid'))('screen definition: %s', (name) => {
    const bad = read<C1ScreenDefinition>(`screen-definition-invalid/${name}`);
    let refused: string;
    try { const r = draw(bad); refused = r.reasons.join(' '); } catch (e) { expect(e).toBeInstanceOf(Refused); refused = (e as Error).message; }
    expect(refused, name).not.toBe('');
  });
  it.each(cases('project-wording-invalid'))('project wording: %s', (name) => {
    const bad = read<C1ProjectWording>(`project-wording-invalid/${name}`);
    expect(() => fromC1Wording(bad, task), name).toThrow(Refused);
  });
});

describe('C1 alignment: Project Setup', () => {
  it('a value need takes the kind of its value; a document need is a document; every need is required', () => {
    const needs = template.setup_needs!.filter((n) => n.kind === 'value' || n.kind === 'document');
    expect(fromC1SetupNeeds(needs)).toEqual([
      { id: 'procedure_document', kind: 'document', required: true },
      { id: 'working_time_zone', kind: 'short_text', required: true },
      { id: 'limit_amount', kind: 'number', required: true, decimals: true },
      { id: 'cut_off_time', kind: 'time', required: true },
    ]);
  });
  it('REQ-E03 maps the approved setup kinds to the existing controls', () => {
    const screen = fromC1({ definition: setup, template });
    expect(checkScreen(screen.definition, screen.fields)).toEqual([]);
    const byId = new Map(screen.fields.map((field) => [field.id, field]));
    for (const need of template.setup_needs!) {
      const field = byId.get(need.id);
      if (need.kind === 'rule') expect(field?.parts?.map((part) => part.kind)).toEqual(['document', 'short_text']);
      if (need.kind === 'queue') expect(field?.parts?.map((part) => part.kind)).toEqual(['short_text', 'short_text', 'reference']);
      if (need.kind === 'role') expect(field?.kind).toBe('short_text');
      if (need.kind === 'accepted_document') expect(field?.parts?.map((part) => part.kind)).toEqual(['short_text']);
    }
  });

  it('REQ-E05 renders the standard document library inside grouped fields', () => {
    const screen = fromC1({ definition: setup, template });
    const need = template.setup_needs!.find((n) => n.kind === 'rule')!;
    const tab = setup.fields.find((field) => field.field === need.id)!.tab;
    const s = mount(<ScreenRenderer {...screen} entered={{}} onEnter={() => undefined} zone="UTC" state="untouched" onSave={() => undefined} onSubmit={() => undefined} tab={tab} />);
    expect(s.one(`[data-field="${need.id}.document"] [data-widget="document-library"]`)).toBeTruthy();
  });

  it('REQ-E05 renders the standard Pick from a list inside grouped fields', () => {
    const screen = fromC1({ definition: setup, template });
    const need = template.setup_needs!.find((n) => n.kind === 'queue')!;
    const tab = setup.fields.find((field) => field.field === need.id)!.tab;
    const s = mount(<ScreenRenderer {...screen} entered={{}} onEnter={() => undefined} zone="UTC" state="untouched" onSave={() => undefined} onSubmit={() => undefined} tab={tab} />);
    expect(s.one(`[data-widget="pick-from-list"] [data-field="${need.id}.backup_queue"]`)).toBeTruthy();
  });
});
