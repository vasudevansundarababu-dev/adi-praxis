'use client';

import { rowNote, sopFileAction, type SopFilePlan, type SopRow } from './sop-file-logic';

/**
 * D-186 (A2; 2 Dec 2026): the review of one file holding several SOPs. Each heading found is a row the PM ticks (an
 * SOP of its own) or unticks (its text stays in the SOP above it), with the id and title filled in and editable.
 * The Add button says what is missing while it is disabled.
 */
export function SopFileReview({ plan, rows, busy, onChange, onAdd, onCancel }: { plan: SopFilePlan; rows: SopRow[]; busy: boolean; onChange: (i: number, patch: Partial<SopRow>) => void; onAdd: () => void; onCancel: () => void }) {
  const action = sopFileAction(plan, rows);
  return (
    <div className="mt-3 space-y-3" data-sop-file-review>
      <p>
        <span className="font-medium">{plan.fileName}</span>: {plan.headings.length} SOP{plan.headings.length === 1 ? '' : 's'} found. Untick a line that doesn’t start an SOP; its text stays in the SOP above it. Each SOP is added as a draft for you to review and approve.
      </p>
      <ul className="space-y-2">
        {plan.headings.map((h, i) => {
          const r = rows[i]!;
          return (
            <li key={h.index} className="rounded border border-line p-3" data-sop-file-heading={h.sopId} data-ticked={r.ticked ? 'yes' : 'no'}>
              <label className="flex items-start gap-2 font-medium">
                <input type="checkbox" className="mt-1" checked={r.ticked} disabled={busy} onChange={(e) => onChange(i, { ticked: e.target.checked })} aria-describedby={`sop-file-${i}`} />
                <span>
                  <span className="sr-only">Add as an SOP: </span>
                  <span className="font-mono">{h.sopId}</span>
                  {h.title ? ` — ${h.title}` : ''}
                </span>
              </label>
              {r.ticked && (
                <div className="ml-6 mt-2 grid gap-2 md:grid-cols-3">
                  <label className="block">
                    <span className="text-xs font-medium">SOP id</span>
                    <input className="input mt-1 w-full font-mono" value={r.sopId} disabled={busy} aria-label={`SOP id, line ${h.line}`} onChange={(e) => onChange(i, { sopId: e.target.value.toUpperCase() })} />
                  </label>
                  <label className="block md:col-span-2">
                    <span className="text-xs font-medium">Title</span>
                    <input className="input mt-1 w-full" value={r.title} disabled={busy} aria-label={`Title, line ${h.line}`} onChange={(e) => onChange(i, { title: e.target.value })} />
                  </label>
                </div>
              )}
              <div id={`sop-file-${i}`} className="ml-6 mt-1 text-xs text-fg-muted">
                <p>
                  Line {h.line} · {h.chars.toLocaleString('en-US')} characters · {rowNote(plan, rows, i)}
                </p>
                {h.preview && <p className="mt-1">{h.preview}</p>}
              </div>
            </li>
          );
        })}
      </ul>
      {plan.preambleChars > 0 && <p className="text-xs text-fg-muted">The {plan.preambleChars.toLocaleString('en-US')} characters before the first SOP aren’t added.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary" disabled={busy || action.problems.length > 0} onClick={onAdd} aria-describedby={action.problems.length ? 'sop-file-why' : undefined} data-sop-file-add>
          {action.label}
        </button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
      {action.problems.length > 0 && (
        <div id="sop-file-why" className="text-sm text-fg-muted">
          {action.problems.length === 1 ? (
            <p>{action.problems[0]}</p>
          ) : (
            <ul className="list-disc pl-5">
              {action.problems.map((p, k) => (
                <li key={k}>{p}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
