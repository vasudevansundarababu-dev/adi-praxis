'use client';

import { useEffect, useMemo, useState } from 'react';
import { fromRows, newRow, OP_WORDS, opsForFact, toRows, type FactOption, type Row, type Rows, type Scalar } from './condition-builder-logic';

/**
 * D-122: "when it applies" (or a derived fact's "true when") as rows: fact, how it compares, value. Values come from the
 * fact's allowed values where it has them, so nobody types codes or JSON. A condition too deep for rows (a "not", nested
 * groups) stays as it is; its JSON is under "Advanced" for an Admin.
 */
export function ConditionBuilder({ id, label, value, onChange, facts, onProblems }: { id: string; label: string; value: string; onChange: (json: string) => void; facts: readonly FactOption[] | null; onProblems?: (p: string[]) => void }) {
  const parsed = useMemo(() => toRows(value), [value]);
  const [rows, setRows] = useState<Rows>(parsed ?? { join: 'all', rows: [] });
  const [problems, setProblems] = useState<string[]>([]);
  const [advanced, setAdvanced] = useState(parsed === null);
  useEffect(() => onProblems?.(problems), [problems, onProblems]);
  const byId = new Map((facts ?? []).map((f) => [f.id, f]));
  const update = (next: Rows) => {
    setRows(next);
    const out = fromRows(next, facts ?? []);
    setProblems(out.problems);
    if (!out.problems.length) onChange(out.json);
  };
  const setRow = (i: number, r: Row) => update({ ...rows, rows: rows.rows.map((x, j) => (j === i ? r : x)) });

  const noFacts = !!facts && facts.length === 0;
  if (advanced || !facts || noFacts) {
    return (
      <div className="mt-2 text-sm" data-condition-advanced>
        <label htmlFor={id} className="flex flex-col">
          <span className="font-medium">{label}</span>
          <span className="text-xs text-fg-muted">{!facts ? 'Loading the project’s facts…' : noFacts ? 'The project’s facts couldn’t be loaded (or it has none yet), so the condition is edited as written.' : 'This condition has more than one level (for example “not”), so it is edited as written. Admin only.'}</span>
          <textarea id={id} rows={6} className="mt-1 rounded-md border border-line bg-surface px-2 py-1.5 font-mono text-xs" value={value} onChange={(e) => onChange(e.target.value)} readOnly={!facts} />
        </label>
        {facts && !noFacts && parsed !== null && (
          <button type="button" className="mt-1 text-xs text-link hover:underline" onClick={() => setAdvanced(false)}>
            Back to the simple form
          </button>
        )}
      </div>
    );
  }
  return (
    <fieldset className="mt-2 text-sm" data-condition-builder={id}>
      <legend className="font-medium">{label}</legend>
      {rows.rows.length > 1 && (
        <label className="mt-1 inline-flex items-center gap-2">
          <span>Applies when</span>
          <select className="rounded-md border border-line bg-surface px-2 py-1" value={rows.join} onChange={(e) => update({ ...rows, join: e.target.value as Rows['join'] })} aria-label="How the lines combine">
            <option value="all">all of these are true</option>
            <option value="any">any of these is true</option>
          </select>
        </label>
      )}
      {rows.rows.length === 0 && <p className="mt-1 text-xs text-fg-muted">No condition yet. Add a line, or tick “Applies always”.</p>}
      <ul className="mt-1 space-y-2">
        {rows.rows.map((r, i) => {
          const f = byId.get(r.fact);
          const ops = opsForFact(f);
          return (
            <li key={i} className="flex flex-wrap items-center gap-2" data-condition-row={i}>
              <select aria-label={`Fact, line ${i + 1}`} className="rounded-md border border-line bg-surface px-2 py-1" value={r.fact} onChange={(e) => setRow(i, newRow(byId.get(e.target.value)))}>
                <option value="">Choose a fact…</option>
                {(facts ?? []).map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label ? `${x.label} (${x.id})` : x.id}
                  </option>
                ))}
              </select>
              <select aria-label={`How it compares, line ${i + 1}`} className="rounded-md border border-line bg-surface px-2 py-1" value={r.op} onChange={(e) => setRow(i, { ...newRow(f, e.target.value as Row['op']) })}>
                {ops.map((o) => (
                  <option key={o} value={o}>
                    {OP_WORDS[o]}
                  </option>
                ))}
              </select>
              <ValueInput row={r} fact={f} line={i + 1} onChange={(v) => setRow(i, { ...r, value: v })} />
              <button type="button" className="text-xs text-link hover:underline" onClick={() => update({ ...rows, rows: rows.rows.filter((_, j) => j !== i) })} aria-label={`Remove line ${i + 1}`}>
                Remove
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" className="btn btn-secondary mt-2" onClick={() => update({ ...rows, rows: [...rows.rows, newRow(undefined)] })}>
        Add a line
      </button>
      {problems.length > 0 && (
        <ul className="mt-1 text-xs text-warning" data-condition-problems>
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-link">Advanced (Admin): the condition as written</summary>
        <button type="button" className="mt-1 text-link hover:underline" onClick={() => setAdvanced(true)}>
          Edit it as written
        </button>
      </details>
    </fieldset>
  );
}

function ValueInput({ row, fact, line, onChange }: { row: Row; fact: FactOption | undefined; line: number; onChange: (v: Row['value']) => void }) {
  const cls = 'rounded-md border border-line bg-surface px-2 py-1';
  if (row.op === 'present' || row.op === 'absent') return null;
  const list = Array.isArray(row.value) ? row.value : row.value === undefined || row.value === '' ? [] : [row.value];
  const allowed = fact?.allowedValues ?? [];
  if (row.op === 'in' || row.op === 'not_in') {
    if (allowed.length)
      return (
        <span className="inline-flex flex-wrap gap-2" role="group" aria-label={`Values, line ${line}`}>
          {allowed.map((a) => (
            <label key={String(a)} className="inline-flex items-center gap-1">
              <input type="checkbox" checked={list.includes(a)} onChange={(e) => onChange(e.target.checked ? [...list, a] : list.filter((x) => x !== a))} />
              {String(a).replace(/_/g, ' ')}
            </label>
          ))}
        </span>
      );
    return <input aria-label={`Values, line ${line} (separate with commas)`} className={cls} value={list.join(', ')} onChange={(e) => onChange(e.target.value.split(',').map((s) => s.trim()).filter(Boolean))} placeholder="CA, NY" />;
  }
  if (row.op === 'between')
    return (
      <span className="inline-flex items-center gap-1">
        <input aria-label={`Low value, line ${line}`} type={fact?.type === 'number' ? 'number' : 'text'} className={`${cls} w-24`} value={String(list[0] ?? '')} onChange={(e) => onChange([e.target.value, list[1] ?? ''])} />
        and
        <input aria-label={`High value, line ${line}`} type={fact?.type === 'number' ? 'number' : 'text'} className={`${cls} w-24`} value={String(list[1] ?? '')} onChange={(e) => onChange([list[0] ?? '', e.target.value])} />
      </span>
    );
  if (fact?.type === 'boolean')
    return (
      <select aria-label={`Value, line ${line}`} className={cls} value={row.value === undefined ? '' : String(row.value)} onChange={(e) => onChange(e.target.value === '' ? '' : e.target.value === 'true')}>
        <option value="">Choose…</option>
        <option value="true">yes (true)</option>
        <option value="false">no (false)</option>
      </select>
    );
  if (allowed.length)
    return (
      <select aria-label={`Value, line ${line}`} className={cls} value={row.value === undefined ? '' : String(row.value)} onChange={(e) => onChange(allowed.find((a) => String(a) === e.target.value) ?? e.target.value)}>
        <option value="">Choose…</option>
        {allowed.map((a) => (
          <option key={String(a)} value={String(a)}>
            {String(a).replace(/_/g, ' ')}
          </option>
        ))}
      </select>
    );
  return <input aria-label={`Value, line ${line}`} type={fact?.type === 'number' ? 'number' : 'text'} className={cls} value={row.value === undefined ? '' : String(row.value as Scalar)} onChange={(e) => onChange(e.target.value)} placeholder={fact?.type === 'string' ? 'for example CA' : ''} />;
}
