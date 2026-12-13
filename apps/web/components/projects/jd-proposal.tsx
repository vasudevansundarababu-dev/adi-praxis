'use client';

import { ProjectJdText, type ProjectJdProposal } from '@praxis/shared';
import { Button, LongTextBox, TextBox } from '@praxis/screen-parts';
import { useId, useState } from 'react';
import { mutate } from '@/lib/client-api';

export function JdTextFields({ value, onChange }: { value: ProjectJdText; onChange: (value: ProjectJdText) => void }) {
  const id = useId();
  return <div className="space-y-2">
    <TextBox id={`${id}-title`} label="Title" required limit={200} value={value.title}
      onChange={(title) => onChange({ title, responsibilities: value.responsibilities })} />
    <LongTextBox id={`${id}-responsibilities`} label="Responsibilities" required limit={10000} value={value.responsibilities}
      onChange={(responsibilities) => onChange({ title: value.title, responsibilities })} />
  </div>;
}

export function JdProposal({ source, onKeep }: { source: () => unknown; onKeep: (proposal: ProjectJdProposal) => void }) {
  const [proposal, setProposal] = useState<ProjectJdProposal | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function write() {
    setPending(true);
    setError(null);
    const result = await mutate<ProjectJdProposal>('POST', '/projects/job-description/propose', source());
    setProposal(result.data);
    setError(result.error);
    setPending(false);
  }

  return <div className="mt-4 space-y-3">
    <Button disabled={pending || !!proposal} onClick={write}>{pending ? 'Writing…' : 'Write with AI'}</Button>
    {error && <p role="alert" className="text-sm text-error">{error}</p>}
    {proposal && <section aria-label="Proposed job description" className="space-y-3 rounded-md border border-line p-4">
      <h3 className="font-semibold">Proposed job description</h3>
      <JdTextFields value={proposal} onChange={(text) => setProposal({ ...text, proposalId: proposal.proposalId })} />
      <div className="flex gap-2">
        <Button disabled={!ProjectJdText.safeParse({ title: proposal.title, responsibilities: proposal.responsibilities }).success} onClick={() => { onKeep(proposal); setProposal(null); }}>Keep</Button>
        <Button onClick={() => setProposal(null)}>Discard</Button>
      </div>
    </section>}
  </div>;
}
