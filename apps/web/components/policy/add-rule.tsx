'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { REQUIREMENT_TYPES } from '@praxis/shared';
import { mutate } from '@/lib/client-api';
import { chosenDocument, manualRuleProblems, manualRuleRequest, REQUIREMENT_TYPE_LABEL, type ManualRuleInput } from './add-rule-logic';

/**
 * D-163 (the UC2–UC4 rehearsal, 1 Dec 2026): a rule added by hand. The API always had the route (`POST …/policy/rules`,
 * origin "manual"), but no screen called it, so a PM's only way to a rule was extraction (a paid service, with rule keys
 * it makes itself). The rule starts as a draft quoted from one document, exactly like an extracted candidate: the PM fills
 * in its library details on the rule's page and approves it the usual way. Nothing here approves anything. The pure
 * parts are in add-rule-logic.ts.
 */
export function AddRuleByHand({ projectId, documents }: { projectId: string; documents: { id: string; title: string; versionId: string; version: number }[] }) {
  const router = useRouter();
  const [form, setForm] = useState<ManualRuleInput>({ documentVersionId: documents[0]?.versionId ?? '', ruleKey: '', title: '', quote: '', requirementType: 'obligation', always: true });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string; ruleId?: string } | null>(null);
  const set = (patch: Partial<ManualRuleInput>) => setForm({ ...form, ...patch });
  // R-12: what the select shows is what is sent, even when the first document arrived after this form was first shown.
  const current: ManualRuleInput = { ...form, documentVersionId: chosenDocument(form.documentVersionId, documents) };
  const problems = manualRuleProblems(current);

  async function add() {
    if (problems.length) return setMsg({ kind: 'error', text: problems.join(' ') });
    setBusy(true);
    setMsg(null);
    const r = await mutate<{ ruleId: string; ruleKey: string; state: string }>('POST', `/projects/${projectId}/policy/rules`, manualRuleRequest(current));
    setBusy(false);
    if (!r.ok || !r.data) return setMsg({ kind: 'error', text: r.error ?? 'The rule could not be added.' });
    const unresolved = r.data.state === 'NEEDS_DEFINITION';
    setMsg({
      kind: unresolved ? 'error' : 'ok',
      text: unresolved
        ? `Added ${r.data.ruleKey}, but its words were not found in the document, so it needs a source quote first. Open it to fix the quote.`
        : `Added ${r.data.ruleKey} as a draft. Open it to fill in its library details, then approve it.`,
      ruleId: r.data.ruleId,
    });
    setForm({ ...form, ruleKey: '', title: '', quote: '' });
    router.refresh();
  }

  return (
    <section aria-labelledby="add-rule-h" className="card p-4 text-sm" data-add-rule>
      <h2 id="add-rule-h" className="font-semibold">
        Add a rule by hand
      </h2>
      <p className="text-fg-muted">
        For a short document, or a rule the extraction missed. Quote the rule’s words from a document; the rule starts as a draft, exactly like an extracted one, and you approve it the usual way.
      </p>
      {documents.length === 0 ? (
        <p className="mt-2">Add a policy document first: every rule quotes its source.</p>
      ) : (
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <label className="block">
            <span className="font-medium">Document *</span>
            <select className="input mt-1 w-full" value={current.documentVersionId} onChange={(e) => set({ documentVersionId: e.target.value })}>
              {documents.map((d) => (
                <option key={d.versionId} value={d.versionId}>
                  {d.title} v{d.version}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="font-medium">Rule key</span>
            <span className="block text-xs text-fg-muted">Optional, for example AML-ESC-01. The rule keeps this id exactly as typed. Left empty, an id is made from the title (it starts with R-).</span>
            <input className="input mt-1 w-full font-mono" name="ruleKey" value={form.ruleKey} onChange={(e) => set({ ruleKey: e.target.value })} />
          </label>
          <label className="block">
            <span className="font-medium">Title *</span>
            <input className="input mt-1 w-full" name="ruleTitle" value={form.title} onChange={(e) => set({ title: e.target.value })} />
          </label>
          <label className="block">
            <span className="font-medium">Kind of rule</span>
            <select className="input mt-1 w-full" value={form.requirementType} onChange={(e) => set({ requirementType: e.target.value as ManualRuleInput['requirementType'] })}>
              {REQUIREMENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {REQUIREMENT_TYPE_LABEL[t]}
                </option>
              ))}
            </select>
          </label>
          <label className="block md:col-span-2">
            <span className="font-medium">The rule, quoted from the document *</span>
            <span className="block text-xs text-fg-muted">Copy the exact words: they are checked against the document and kept as the rule’s source. You can reword the rule afterwards on its page.</span>
            <textarea className="input mt-1 min-h-20 w-full" name="ruleQuote" value={form.quote} onChange={(e) => set({ quote: e.target.value })} />
          </label>
          <label className="flex items-start gap-2 md:col-span-2">
            <input type="checkbox" className="mt-1" name="ruleAlways" checked={form.always} onChange={(e) => set({ always: e.target.checked })} />
            <span>
              It applies always (no condition)
              <span className="block text-xs text-fg-muted">Untick to set when it applies on the rule’s page.</span>
            </span>
          </label>
          <div className="md:col-span-2">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void add()}>
              {busy ? 'Adding…' : 'Add as a draft'}
            </button>
          </div>
        </div>
      )}
      {msg && (
        <p role={msg.kind === 'error' ? 'alert' : 'status'} className={`mt-2 ${msg.kind === 'error' ? 'text-error' : 'text-success'}`}>
          {msg.text}{' '}
          {msg.ruleId && (
            <Link className="text-link hover:underline" href={`/projects/${projectId}/policy/rules/${msg.ruleId}`}>
              Open the rule
            </Link>
          )}
        </p>
      )}
    </section>
  );
}
