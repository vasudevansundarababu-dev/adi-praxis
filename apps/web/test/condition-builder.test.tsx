import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ConditionBuilder } from '@/components/policy/condition-builder';
import { fromRows, newRow, opsForFact, toRows, type FactOption } from '@/components/policy/condition-builder-logic';
import { a11yProblems } from './a11y';

/**
 * D-122: the rule page asked for a condition and a defined fact as JSON. Now: rows of fact, how it compares and value,
 * with the fact's allowed values to choose from. Anything deeper than one level stays as written (Advanced, Admin).
 */
const FACTS: FactOption[] = [
  { id: 'governing_state', label: 'Governing state', type: 'string', allowedValues: [] },
  { id: 'product', label: 'Product', type: 'enum', allowedValues: ['individual', 'adult_joint', 'teen_joint'] },
  { id: 'age_on_submission', label: 'Age on submission', type: 'number', allowedValues: [] },
  { id: 'us_person', label: null, type: 'boolean', allowedValues: [] },
];
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');

describe('D-122: conditions as rows, not JSON', () => {
  it('reads one comparison, or all / any of plain comparisons, as rows; anything deeper is kept as written', () => {
    expect(toRows('{"fact":"product","op":"eq","value":"teen_joint"}')).toEqual({ join: 'all', rows: [{ fact: 'product', op: 'eq', value: 'teen_joint' }] });
    expect(toRows('{"any":[{"fact":"governing_state","op":"eq","value":"CA"},{"fact":"age_on_submission","op":"lt","value":18}]}')?.join).toBe('any');
    expect(toRows('')).toEqual({ join: 'all', rows: [] });
    expect(toRows('{"not":{"fact":"us_person","op":"eq","value":true}}')).toBeNull();
    expect(toRows('{"all":[{"any":[{"fact":"product","op":"eq","value":"x"}]}]}')).toBeNull();
    expect(toRows('{not json')).toBeNull();
  });

  it('writes rows back as the condition, typed for each fact, and names what is missing', () => {
    const one = fromRows({ join: 'all', rows: [{ fact: 'age_on_submission', op: 'gte', value: '18' }] }, FACTS);
    expect(JSON.parse(one.json)).toEqual({ fact: 'age_on_submission', op: 'gte', value: 18 });
    const two = fromRows({ join: 'any', rows: [{ fact: 'product', op: 'in', value: ['individual', 'adult_joint'] }, { fact: 'us_person', op: 'eq', value: 'true' }] }, FACTS);
    expect(JSON.parse(two.json)).toEqual({ any: [{ fact: 'product', op: 'in', value: ['individual', 'adult_joint'] }, { fact: 'us_person', op: 'eq', value: true }] });
    expect(fromRows({ join: 'all', rows: [] }, FACTS)).toEqual({ json: '', problems: [] });
    expect(fromRows({ join: 'all', rows: [newRow(undefined)] }, FACTS).problems).toEqual(['Choose a fact for every line.']);
    expect(fromRows({ join: 'all', rows: [{ fact: 'governing_state', op: 'eq', value: '' }] }, FACTS).problems).toEqual(['Give a value for Governing state.']);
    expect(fromRows({ join: 'all', rows: [{ fact: 'age_on_submission', op: 'between', value: ['16'] }] }, FACTS).problems).toEqual(['Give a low and a high value for Age on submission.']);
    expect(JSON.parse(fromRows({ join: 'all', rows: [{ fact: 'governing_state', op: 'present', value: undefined }] }, FACTS).json)).toEqual({ fact: 'governing_state', op: 'present' });
    // A round trip keeps the condition as it was.
    const c = '{"all":[{"fact":"governing_state","op":"eq","value":"CA"},{"fact":"product","op":"in","value":["teen_joint"]}]}';
    expect(JSON.parse(fromRows(toRows(c)!, FACTS).json)).toEqual(JSON.parse(c));
  });

  it('offers the operators each fact allows', () => {
    expect(opsForFact(FACTS[1])).toContain('in');
    expect(opsForFact(FACTS[2])).toContain('between');
  });

  it('renders rows with the fact’s allowed values as choices, no JSON box; deeper conditions show as written', () => {
    const m = renderToStaticMarkup(<ConditionBuilder id="c" label="When it applies" value='{"fact":"product","op":"eq","value":"teen_joint"}' onChange={() => undefined} facts={FACTS} />);
    expect(m).toContain('data-condition-builder="c"');
    expect(text(m)).toContain('Product (product)');
    expect(m).toContain('<option value="teen_joint" selected="">teen joint</option>');
    expect(m).not.toContain('<textarea');
    expect(a11yProblems(m)).toEqual([]);
    const deep = renderToStaticMarkup(<ConditionBuilder id="d" label="When it applies" value='{"not":{"fact":"us_person","op":"eq","value":true}}' onChange={() => undefined} facts={FACTS} />);
    expect(deep).toContain('data-condition-advanced');
    expect(text(deep)).toContain('more than one level');
    expect(text(renderToStaticMarkup(<ConditionBuilder id="e" label="x" value="" onChange={() => undefined} facts={null} />))).toContain('Loading the project’s facts');
  });
});
