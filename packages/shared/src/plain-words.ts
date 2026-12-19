/**
 * 20 Dec 2026: a code-like value from a template or a choice list ("scope-confirmed", "enhanced-review",
 * "retry_once_could_not_complete") read as words ("Scope confirmed"). Text that already reads as words is kept.
 */
export function plainWords(value: string): string {
  const v = value.trim();
  if (!/^[A-Za-z0-9]+(?:[-_.][A-Za-z0-9]+)+$/.test(v)) return v;
  const words = v.replace(/[-_.]+/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
