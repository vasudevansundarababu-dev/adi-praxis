import { describe, expect, it, vi } from 'vitest';
import { countText, filterRows, nextSort, pageCount, pageRows, PAGE_SIZES, searchRows, sortRows, Table, type Column, type Row } from '../src';
import { click, mount, type } from './helpers';

const COLUMNS: Column[] = [
  { id: 'name', label: 'Item', searchable: true, sortable: true },
  { id: 'group', label: 'Group', searchable: true },
  { id: 'count', label: 'Count', sortable: true, number: true },
];
const rows = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({ id: `r${i + 1}`, values: { name: `Item ${i + 1}`, group: ['Red', 'Green', 'Blue'][i % 3]!, count: (i * 7) % 23 } }));
const table = (n: number, extra: Partial<Parameters<typeof Table>[0]> = {}) => <Table title="Items" columns={COLUMNS} rows={rows(n)} emptyText="No items yet." {...extra} />;
const shownNames = (s: ReturnType<typeof mount>) => s.all('tbody tr th').map((c) => c.textContent);

describe('REQ-C07 tables: the rules, one by one', () => {
  it('search looks in the searchable columns only', () => {
    expect(searchRows(rows(30), COLUMNS, 'item 12').map((r) => r.id)).toEqual(['r12']);
    expect(searchRows(rows(30), COLUMNS, 'green').length).toBe(10);
    expect(searchRows(rows(30), COLUMNS, '22')).toHaveLength(1); // "Item 22" by name; the count column is not searchable
  });
  it('filters by a column value', () => {
    expect(filterRows(rows(9), { group: 'Blue' }).map((r) => r.id)).toEqual(['r3', 'r6', 'r9']);
    expect(filterRows(rows(9), { group: '' })).toHaveLength(9);
  });
  it('sorts ascending, then descending, then back to the default order; numbers as numbers', () => {
    expect(nextSort(null, 'count')).toEqual({ columnId: 'count', direction: 'ascending' });
    expect(nextSort({ columnId: 'count', direction: 'ascending' }, 'count')).toEqual({ columnId: 'count', direction: 'descending' });
    expect(nextSort({ columnId: 'count', direction: 'descending' }, 'count')).toBeNull();
    expect(sortRows(rows(12), { columnId: 'name', direction: 'ascending' }).slice(0, 3).map((r) => r.values.name)).toEqual(['Item 1', 'Item 2', 'Item 3']);
    const counts = sortRows(rows(12), { columnId: 'count', direction: 'descending' }).map((r) => r.values.count as number);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
  });
  it('pages with a choice of 10, 25 or 50 rows and says "21 to 30 of 143"', () => {
    expect([...PAGE_SIZES]).toEqual([10, 25, 50]);
    expect(countText(143, 3, 10)).toBe('21 to 30 of 143');
    expect(countText(143, 6, 25)).toBe('126 to 143 of 143');
    expect(pageCount(143, 50)).toBe(3);
    expect(pageRows(rows(143), 3, 10).map((r) => r.id)).toEqual(['r21', 'r22', 'r23', 'r24', 'r25', 'r26', 'r27', 'r28', 'r29', 'r30']);
  });
});

describe('REQ-C07 tables: on the screen', () => {
  it('starts at 10 rows with search, a count and paging; never an endless list', () => {
    const s = mount(table(34));
    expect(shownNames(s)).toHaveLength(10);
    expect(s.one('[data-table-search]')).toBeTruthy();
    expect(s.one('[data-table-count]').textContent).toBe('1 to 10 of 34');
    expect(s.all<HTMLOptionElement>('[data-table-size] option').map((o) => o.value)).toEqual(['10', '25', '50']);
    click(s.one('[data-action="next"]'));
    expect(s.one('[data-table-count]').textContent).toBe('11 to 20 of 34');
    type(s.one('[data-table-size]'), '25');
    expect(shownNames(s)).toHaveLength(25);
    expect(s.one('[data-table-count]').textContent).toBe('1 to 25 of 34');
  });

  it('search narrows the rows, and "no matches" names what was typed and offers Clear', () => {
    const s = mount(table(34));
    type(s.one('[data-table-search]'), 'item 3');
    expect(shownNames(s)).toEqual(['Item 3', 'Item 13', 'Item 23', 'Item 30', 'Item 31', 'Item 32', 'Item 33', 'Item 34']);
    expect(s.one('[data-table-count]').textContent).toBe('1 to 8 of 8');
    type(s.one('[data-table-search]'), 'xyz');
    expect(s.one('[data-table-no-matches]').textContent).toBe("No matches for 'xyz'. Clear search.");
    click(s.one('[data-table-no-matches] button'));
    expect(shownNames(s)).toHaveLength(10);
  });

  it('filters sit beside the search', () => {
    const s = mount(table(34, { filters: [{ columnId: 'group', label: 'Group', options: ['Red', 'Green', 'Blue'] }] }));
    type(s.one('[data-table-filter="group"]'), 'Blue');
    expect(s.one('[data-table-count]').textContent).toBe('1 to 10 of 11');
    click(s.one('[data-action="clear"]'));
    expect(s.one('[data-table-count]').textContent).toBe('1 to 10 of 34');
  });

  it('columns sort from their heading, and the heading says which way', () => {
    const s = mount(table(34));
    click(s.one('[data-sort="count"]'));
    expect(s.one('th[aria-sort]').getAttribute('aria-sort')).toBe('ascending');
    const first = s.all('tbody tr td').filter((_, i) => i % 2 === 1).map((c) => Number(c.textContent));
    expect(first).toEqual([...first].sort((a, b) => a - b));
    expect(s.all('[data-sort]').map((b) => b.getAttribute('data-sort'))).toEqual(['name', 'count']);
  });

  it('one main action top right and row actions in the last column', () => {
    const main = vi.fn();
    const open = vi.fn();
    const s = mount(table(3, { mainAction: { label: 'Add an item', onAction: main }, rowActions: [{ label: 'Open', onAction: open }] }));
    expect(s.all('[data-action="main"]')).toHaveLength(1);
    click(s.one('[data-action="main"]'));
    expect(main).toHaveBeenCalled();
    expect(s.all('thead th').pop()?.textContent).toBe('Actions');
    click(s.one('tbody tr [data-row-action="Open"]'));
    expect(open.mock.calls[0]![0].id).toBe('r1');
  });

  it('empty: says what goes here and shows the action that adds the first row', () => {
    const s = mount(table(0, { mainAction: { label: 'Add an item', onAction: () => undefined } }));
    expect(s.one('[data-table-empty]').textContent).toContain('No items yet.');
    expect(s.one('[data-table-empty] button').textContent).toBe('Add an item');
    expect(s.all('table')).toEqual([]);
  });

  it('loading and error each have one look, in words', () => {
    expect(mount(table(0, { state: 'loading' })).one('[data-table-loading]').textContent).toBe('Loading items…');
    const failed = mount(table(0, { state: 'error', errorText: 'The list did not arrive. Open the page again.' }));
    expect(failed.one('[data-widget="message"]').textContent).toContain('Items could not be loaded');
    expect(failed.text()).toContain('The list did not arrive. Open the page again.');
  });
});

describe('REQ-F13 on a phone a table becomes cards', () => {
  it('each row is a card showing the same columns as label and value; search and paging stay; actions sit at the foot', () => {
    const s = mount(table(34, { rowActions: [{ label: 'Open', onAction: () => undefined }] }));
    const cards = s.all('[data-phone-form="cards"] [data-card]');
    expect(cards).toHaveLength(10);
    expect([...cards[0]!.querySelectorAll('dt')].map((d) => d.textContent)).toEqual(COLUMNS.map((c) => c.label));
    expect([...cards[0]!.querySelectorAll('dd')].map((d) => d.textContent)).toEqual(['Item 1', 'Red', '0']);
    expect(cards[0]!.lastElementChild?.hasAttribute('data-card-actions')).toBe(true);
    expect(cards[0]!.querySelector('[data-card-actions] button')?.className).toContain('min-h-11');
    // The cards are what a phone shows; the table is what a desktop shows.
    expect(s.one('[data-phone-form="cards"]').className).toContain('sm:hidden');
    expect(s.one('[data-desktop-form="table"]').className).toMatch(/(^| )hidden /);
    expect(s.one('[data-desktop-form="table"]').className).toContain('sm:block');
    expect(s.one('[data-table-search]')).toBeTruthy();
    expect(s.one('[data-table-count]')).toBeTruthy();
  });
});
