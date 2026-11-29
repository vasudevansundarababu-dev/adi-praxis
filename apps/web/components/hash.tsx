'use client';

import { useState } from 'react';

/**
 * Hashes and ids (UI standard §3 rule 3; D-199, owner 29 Nov 2026: "Sha is truncated"). `FullHash` shows the whole value,
 * wrapping, with a Copy button: use it where a person must paste the value elsewhere (an export's file SHA-256 into
 * Studio's Rule imports). `ShortHash` shows a short form with the full value on hover and a Copy button that copies the
 * full value. Never editable.
 */
function useCopy(value: string) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied('yes');
    } catch {
      setCopied('no');
    }
    setTimeout(() => setCopied(null), 2000);
  };
  return { copied, copy };
}

function CopyButton({ value, label, copy, copied }: { value: string; label: string; copy: () => Promise<void>; copied: 'yes' | 'no' | null }) {
  return (
    <button type="button" className="btn btn-secondary ml-2 px-2 py-0.5 text-xs" onClick={() => void copy()} aria-label={`Copy ${label}`} data-copy={value}>
      {copied === 'yes' ? 'Copied' : copied === 'no' ? 'Select and copy' : 'Copy'}
    </button>
  );
}

export function FullHash({ value, label = 'SHA-256' }: { value: string; label?: string }) {
  const { copied, copy } = useCopy(value);
  return (
    <span className="inline">
      <code className="break-all font-mono text-xs" data-full-hash>
        {value}
      </code>
      <CopyButton value={value} label={label} copy={copy} copied={copied} />
      <span role="status" aria-live="polite" className="sr-only">
        {copied === 'yes' ? `${label} copied` : ''}
      </span>
    </span>
  );
}

export function ShortHash({ value, length = 12, label = 'SHA-256' }: { value: string | null | undefined; length?: number; label?: string }) {
  const { copied, copy } = useCopy(value ?? '');
  if (!value) return <span className="font-mono text-xs">—</span>;
  return (
    <span className="inline-flex items-center">
      <code className="font-mono text-xs" title={value} data-short-hash>
        {value.slice(0, length)}…
      </code>
      <CopyButton value={value} label={label} copy={copy} copied={copied} />
    </span>
  );
}
