'use client';

import { controlBox, cx } from '../ui';
import { describedBy, FieldShell, widthClass, type FieldProps } from './field-shell';

interface TextProps extends FieldProps {
  value: string;
  onChange: (value: string) => void;
  /** The most characters allowed. Shown when there is one. */
  limit?: number;
}

/** Text box: one line. Shows the limit when there is one; trims spaces at the ends. */
export function TextBox(p: TextProps) {
  const noteId = `${p.id}-count`;
  return (
    <FieldShell {...p} readOnlyText={p.value} note={p.limit ? <span id={noteId}>{p.value.length} of {p.limit} characters</span> : undefined}>
      <input
        id={p.id}
        type="text"
        data-control="text_box"
        className={cx(controlBox, widthClass(p.width))}
        value={p.value}
        maxLength={p.limit}
        placeholder={p.example}
        required={p.required}
        disabled={Boolean(p.offReason)}
        aria-invalid={p.error ? true : undefined}
        aria-describedby={describedBy(p, p.limit ? noteId : undefined)}
        onChange={(e) => p.onChange(e.target.value)}
        onBlur={(e) => { const t = e.target.value.trim(); if (t !== e.target.value) p.onChange(t); }}
      />
    </FieldShell>
  );
}

/** Long text box: several lines. Grows with the text up to a set height, then scrolls; shows the count against the limit. */
export function LongTextBox(p: TextProps) {
  const noteId = `${p.id}-count`;
  return (
    <FieldShell {...p} readOnlyText={p.value} note={<span id={noteId}>{p.limit ? `${p.value.length} of ${p.limit} characters` : `${p.value.length} characters`}</span>}>
      <textarea
        id={p.id}
        data-control="long_text_box"
        className={cx(controlBox, 'field-sizing-content max-h-64 min-h-24 w-full overflow-y-auto')}
        value={p.value}
        maxLength={p.limit}
        placeholder={p.example}
        required={p.required}
        disabled={Boolean(p.offReason)}
        aria-invalid={p.error ? true : undefined}
        aria-describedby={describedBy(p, noteId)}
        onChange={(e) => p.onChange(e.target.value)}
      />
    </FieldShell>
  );
}

interface NumberProps extends FieldProps {
  /** The number as typed. Empty when nothing is entered. */
  value: string;
  onChange: (value: string) => void;
  unit?: string;
  min?: number;
  max?: number;
  /** Whether a decimal point is allowed. */
  decimals?: boolean;
}

/** Keeps digits, one leading minus and (when allowed) one decimal point. Letters are refused. */
export function keepNumber(text: string, decimals = false): string {
  let out = '';
  for (const ch of text) {
    if (ch >= '0' && ch <= '9') out += ch;
    else if (ch === '-' && out === '') out += ch;
    else if (ch === '.' && decimals && !out.includes('.')) out += ch;
  }
  return out;
}

/** The allowed range in words, or nothing when there is none. */
export function rangeText(min?: number, max?: number): string | undefined {
  const n = (v: number) => v.toLocaleString('en-GB');
  if (min !== undefined && max !== undefined) return `Between ${n(min)} and ${n(max)}.`;
  if (min !== undefined) return `${n(min)} or more.`;
  if (max !== undefined) return `${n(max)} or less.`;
  return undefined;
}

/** Number box: the unit beside it; states the allowed range; refuses letters. Never a slider. */
export function NumberBox(p: NumberProps) {
  const noteId = `${p.id}-range`;
  const range = rangeText(p.min, p.max);
  return (
    <FieldShell {...p} width={p.width ?? 'short'} readOnlyText={p.value ? `${p.value}${p.unit ? ` ${p.unit}` : ''}` : ''} note={range ? <span id={noteId}>{range}</span> : undefined}>
      <div className="flex items-center gap-2">
        <input
          id={p.id}
          type="text"
          inputMode={p.decimals ? 'decimal' : 'numeric'}
          data-control="number_box"
          className={cx(controlBox, 'font-mono tabular-nums', widthClass(p.width, 'short'))}
          value={p.value}
          placeholder={p.example}
          required={p.required}
          disabled={Boolean(p.offReason)}
          aria-invalid={p.error ? true : undefined}
          aria-describedby={describedBy(p, range ? noteId : undefined)}
          onChange={(e) => p.onChange(keepNumber(e.target.value, p.decimals))}
        />
        {p.unit ? <span data-unit className="font-sans text-base text-ink sm:text-sm">{p.unit}</span> : null}
      </div>
    </FieldShell>
  );
}
