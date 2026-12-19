import { z } from 'zod';

/**
 * Review of PR #163 (owner's rule: no free text for coverage): a situation's fact takes a value of the fact's own type,
 * chosen with a typed widget. Yes/no for a boolean, a number for a number, a date range for a date, one of the allowed
 * values for any fact that lists them. A fact with no type or values the case model gives cannot be used.
 */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const DateRange = z.object({ from: isoDate, to: isoDate }).strict();
export const FactValue = z.union([z.string().max(200), z.number().finite(), z.boolean(), DateRange]);
export type FactValue = z.infer<typeof FactValue>;

type Fact = { type: string; allowed?: readonly (string | number | boolean)[] | null; label: string };

/** Why a fact can't be used in a situation, or null when it can. */
export function factUnusable(f: Fact): string | null {
  if (f.allowed?.length || f.type === 'boolean' || f.type === 'number' || f.type === 'date') return null;
  return `${f.label} has no type or values in the case model, so it can't be used in a situation.`;
}

/** Whether a value fits the fact's type. */
export function factValueFits(f: Fact, v: unknown): boolean {
  if (factUnusable(f)) return false;
  if (f.allowed?.length) return f.allowed.includes(v as string);
  if (f.type === 'boolean') return typeof v === 'boolean';
  if (f.type === 'number') return typeof v === 'number' && Number.isFinite(v);
  const r = DateRange.safeParse(v);
  return r.success && r.data.from <= r.data.to;
}
