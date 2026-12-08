import { publicText, TEMPLATE_INSTRUCTIONS } from '@praxis/shared';
export function TemplateInstructions({ workflow, audience }: { workflow: string; audience: 'author' | 'reviewer' }) {
  const normal = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const guide = TEMPLATE_INSTRUCTIONS.find(x => normal(x.name) === normal(workflow));
  if (!guide) return <p className="text-sm text-fg-muted">Template instructions are not yet configured. Ask the project manager before submitting.</p>;
  const entries = audience === 'author' ? guide.fields : guide.reviews;
  return <details className="min-w-0 rounded border border-line p-4"><summary className="font-semibold">{audience === 'author' ? 'Authoring' : 'Reviewing'} instructions · 8 {audience === 'author' ? 'sections' : 'checks'}</summary><div className="mt-3 space-y-3"><p className="text-sm">What to expect, what each field means and what you need to do.</p><details><summary>Field meanings and how to fill them</summary>{guide.glossary.map(f => <section key={f.title} className="mt-3"><h3 className="font-medium">{publicText(f.title)}</h3><p className="text-sm">{publicText(f.text)}</p></section>)}</details>{entries.map(f => <section key={f.title}><h3 className="font-medium">{publicText(f.title)}</h3><p className="whitespace-pre-wrap break-words text-sm">{publicText(f.text)}</p></section>)}</div></details>;
}
