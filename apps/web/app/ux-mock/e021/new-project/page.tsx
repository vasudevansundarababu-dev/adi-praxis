import { TEMPLATE_VERSIONS } from '../data';
import { Back, Field, Help, Pill } from '../ui';

export default function NewProjectMock() {
  const chosen = TEMPLATE_VERSIONS[0]!;
  return (
    <div>
      <Back href="/ux-mock/e021" label="Projects" />
      <h1 className="mt-2 text-2xl font-semibold">New project</h1>
      <p className="mt-1 max-w-3xl text-sm text-fg-muted">A project is built from one released template version. The template decides the project’s setup tabs and the sections of every task. You can move to a newer version later.</p>

      <ol className="stepper mt-4">
        <li data-state="current"><span className="dot">1</span>Template</li>
        <li><span className="dot">2</span>Details</li>
        <li><span className="dot">3</span>People and review</li>
        <li><span className="dot">4</span>Check and create</li>
      </ol>

      <section className="card mt-6 p-4">
        <h2 className="text-lg font-semibold">1. Choose a released template version</h2>
        <p className="text-sm text-fg-muted">Only versions released in Studio are listed. Drafts never appear here.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <input className="input max-w-sm" placeholder="Search templates" defaultValue="" aria-label="Search templates" />
        </div>
        <ul className="mt-3 grid gap-3 md:grid-cols-2">
          {TEMPLATE_VERSIONS.map((t, i) => (
            <li key={`${t.name}-${t.version}`} className={`rounded border p-3 text-sm ${i === 0 ? 'border-2 border-primary' : 'border-line'}`}>
              <label className="flex items-start gap-2">
                <input type="radio" name="tv" defaultChecked={i === 0} className="mt-1" />
                <span>
                  <span className="font-medium">{t.name}</span> · version {t.version} {t.note && <Pill tone={i === 0 ? 'success' : 'info'}>{t.note}</Pill>}
                  <span className="block text-xs text-fg-muted">Released {t.released} by {t.by}</span>
                  <span className="mt-1 block text-xs"><span className="text-fg-muted">Project setup:</span> {t.sections.join(' · ')}</span>
                  <span className="block text-xs"><span className="text-fg-muted">Task sections:</span> {t.taskSections.join(' · ')}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </section>

      <section className="card mt-4 p-4">
        <h2 className="text-lg font-semibold">2. Details</h2>
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          <Field label="Project name *"><input className="input w-full" defaultValue="Next Bank: AML alert triage pilot" /></Field>
          <Field label="Client *"><input className="input w-full" defaultValue="Next Bank (pilot)" /></Field>
          <Field label="Test-only project" hint="Tasks from a test-only project never reach a real benchmark."><span className="flex items-center gap-2"><input type="checkbox" defaultChecked /> Yes, test only</span></Field>
          <Field label="Review route" hint="Who checks a task before it is approved."><select className="input w-full" defaultValue="sme-pm"><option value="sme-pm">Reviewer (SME), then PM</option></select></Field>
        </div>
      </section>

      <section className="card mt-4 p-4 text-sm">
        <h2 className="text-lg font-semibold">What this version sets up</h2>
        <p className="text-fg-muted">From {chosen.name}, version {chosen.version}:</p>
        <p className="mt-2"><span className="font-medium">Project tabs:</span> {chosen.sections.join(' · ')}</p>
        <p><span className="font-medium">Task sections:</span> {chosen.taskSections.join(' · ')}</p>
        <div className="mt-4 flex gap-2">
          <button className="btn btn-primary" type="button">Continue</button>
          <button className="btn btn-secondary" type="button">Cancel</button>
        </div>
      </section>
      <Help>TEMPLATE VERSION. A released template from Studio. It decides which setup tabs the project has (for example SOPs and Profiles for AML) and which sections every task has. Only a template designer in Studio changes sections; each change is a new version.</Help>
    </div>
  );
}
