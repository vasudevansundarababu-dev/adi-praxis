import Link from 'next/link';

const SCREENS = [
  ['1. Create a project from a released template version', '/ux-mock/e021/new-project'],
  ['2. Project setup tabs and the readiness check', '/ux-mock/e021/project'],
  ['3. SOP library', '/ux-mock/e021/project?tab=sops'],
  ['4. Profile form (Next Bank India and US)', '/ux-mock/e021/project?tab=profiles'],
  ['5. AML UC1 A1 task form', '/ux-mock/e021/task'],
  ['6. View as agent', '/ux-mock/e021/task/agent'],
  ['7. Move to the newer version', '/ux-mock/e021/move'],
  ['8. The project’s export target', '/ux-mock/e021/export'],
] as const;

export default function MockIndex() {
  return (
    <div>
      <h1 className="text-2xl font-semibold">E-021 mock screens</h1>
      <p className="mt-1 max-w-3xl text-sm text-fg-muted">Template-driven projects: the project and task screens come from the template’s sections. Sample data is the SBI A1 task from E-020.</p>
      <ul className="mt-4 grid gap-2 md:grid-cols-2">
        {SCREENS.map(([label, href]) => (
          <li key={href}>
            <Link href={href} className="card card-link block p-4 text-sm font-medium">
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
