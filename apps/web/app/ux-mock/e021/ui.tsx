import Link from 'next/link';
import type { ReactNode } from 'react';
import { PROJECT } from './data';

/** Small shared pieces for the E-021 mock, in the console's own classes (card, btn, pill, input). */
export function Back({ href = '/ux-mock/e021/project', label = PROJECT.name }: { href?: string; label?: string }) {
  return (
    <Link href={href} className="text-sm text-link hover:underline">
      ← {label}
    </Link>
  );
}

export function Pill({ tone, children }: { tone: 'success' | 'warning' | 'error' | 'info' | 'brand'; children: ReactNode }) {
  return <span className={`pill pill-${tone}`}>{children}</span>;
}

export function Help({ children }: { children: ReactNode }) {
  return (
    <p className="mt-6 max-w-3xl border-t border-line pt-3 text-sm text-fg-muted">
      <strong>Help:</strong> {children}
    </p>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="font-medium">{label}</span>
      {hint && <span className="block text-xs text-fg-muted">{hint}</span>}
      <span className="mt-1 block">{children}</span>
    </label>
  );
}

export function Th({ children }: { children?: ReactNode }) {
  return <th className="py-1 pr-3">{children}</th>;
}

export function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="text-xs text-fg-muted">
            {head.map((h, i) => (
              <Th key={i}>{h}</Th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function Td({ children, mono }: { children?: ReactNode; mono?: boolean }) {
  return <td className={`py-2 pr-3 align-top ${mono ? 'font-mono text-xs' : ''}`}>{children}</td>;
}

export function TemplateBadge() {
  return (
    <p className="mt-1 text-sm text-fg-muted">
      Template <span className="font-medium text-fg">{PROJECT.template.name}</span>, version {PROJECT.template.version} · {PROJECT.client} · Test-only project
    </p>
  );
}
