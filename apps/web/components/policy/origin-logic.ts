/**
 * A rule version's origin in words. Origins with a detail after ":" are labelled by their kind ("extraction:<model>" is
 * the map's "extraction"); "design:<run>" names the design run it was imported from (E-030). Pure.
 */
export function originLabel(origin: string | null | undefined, labels: Record<string, string>): string {
  if (!origin) return '—';
  if (labels[origin]) return labels[origin]!;
  const at = origin.indexOf(':');
  if (at <= 0) return origin;
  const kind = origin.slice(0, at);
  if (kind === 'design') return `From design run ${origin.slice(at + 1)}`;
  return labels[kind] ?? origin;
}
