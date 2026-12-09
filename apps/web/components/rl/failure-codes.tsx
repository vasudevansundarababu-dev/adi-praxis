export type Code = { code: string; label: string; category: string };

export function FailureCodes({ items }: { items: Code[] }) {
  return (
    <ul className="card mt-6 divide-y divide-line text-sm">
      {items.map((item) => (
        <li key={item.code} className="flex flex-wrap items-center gap-x-3 px-3 py-2">
          <span>{item.label}</span>
          <span className="font-mono text-xs text-fg-muted">{item.category}</span>
        </li>
      ))}
    </ul>
  );
}
