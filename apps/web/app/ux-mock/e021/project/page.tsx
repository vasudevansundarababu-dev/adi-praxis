import Link from 'next/link';
import { PolicyTabs } from '@/components/policy/policy-tabs';
import { PROFILES, PROJECT, PROJECT_SECTIONS, SOPS } from '../data';
import { Field, Help, Pill, Table, Td, TemplateBadge } from '../ui';

type Profile = (typeof PROFILES)['in'];

function ProfileForm({ p, open }: { p: Profile; open?: boolean }) {
  return (
    <details className="card p-4" open={open} data-profile={p.entity}>
      <summary className="cursor-pointer">
        <span className="font-semibold">{p.name}</span> <span className="text-sm text-fg-muted">({p.entity}, {p.jurisdiction})</span> <Pill tone="success">Confirmed · version 1</Pill>
      </summary>
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        <Field label="Entity *"><input className="input w-full" defaultValue={p.entity} /></Field>
        <Field label="Jurisdiction *" hint="ISO code, for example IN or US-CA"><input className="input w-full" defaultValue={p.jurisdiction} /></Field>
        <Field label="Currency *"><input className="input w-full" defaultValue={p.currency} /></Field>
        <Field label="Time zone *" hint="Due times and windows are counted in it"><input className="input w-full" defaultValue={p.timeZone} /></Field>
        <Field label="Business calendar *" hint="Business days skip its holidays"><input className="input w-full" defaultValue={p.calendar} /></Field>
        <Field label="Source hierarchy" hint="Which evidence wins when sources disagree"><input className="input w-full" defaultValue={p.sources} /></Field>
      </div>
      <h3 className="mt-5 font-semibold">Queues, backups and targets</h3>
      <Table head={['Route', 'Primary queue', 'Backup queue', 'Acknowledgement target', 'Internal due time']}>
        {p.queues.map((q) => (
          <tr key={q.route} className="border-t border-line">
            <Td>{q.route}</Td>
            <Td><input className="input w-full font-mono text-xs" defaultValue={q.primary} aria-label={`${q.route} primary queue`} /></Td>
            <Td><input className="input w-full font-mono text-xs" defaultValue={q.backup} aria-label={`${q.route} backup queue`} /></Td>
            <Td><input className="input w-full" defaultValue={q.ack} aria-label={`${q.route} acknowledgement target`} /></Td>
            <Td><input className="input w-full" defaultValue={q.due} aria-label={`${q.route} due time`} /></Td>
          </tr>
        ))}
      </Table>
      <button className="btn btn-secondary mt-2" type="button">Add a route</button>
      <h3 className="mt-5 font-semibold">Delegated authority</h3>
      <Table head={['Action', 'Who may do it']}>
        {p.authority.map((a) => (
          <tr key={a.action} className="border-t border-line">
            <Td>{a.action}</Td>
            <Td><input className="input w-full" defaultValue={a.who} aria-label={`${a.action}: who`} /></Td>
          </tr>
        ))}
      </Table>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button className="btn btn-primary" type="button">Save as version 2</button>
        <span className="text-xs text-fg-muted">Confirmed 2026-11-30 10:40 by Ana (PM). Tasks keep the version they were written against.</span>
      </div>
    </details>
  );
}

export default async function ProjectSetupMock({ searchParams }: { searchParams?: Promise<Record<string, string | undefined>> }) {
  const sp = (await searchParams) ?? {};
  const done = PROJECT_SECTIONS.filter((s) => s.status === 'done').length;
  const next = PROJECT_SECTIONS.find((s) => s.status !== 'done');

  const tabs = [
    {
      key: 'profiles',
      label: 'Profiles',
      badge: '2',
      content: (
        <section className="space-y-4">
          <p className="max-w-3xl text-sm text-fg-muted">One profile per bank entity. Tasks pick the profile by their Facts (entity). The environment and the rules read queues, due times and authority from it.</p>
          <ProfileForm p={PROFILES.in} open />
          <ProfileForm p={PROFILES.us} />
          <button className="btn btn-secondary" type="button">Add a profile</button>
          <Help>PROFILE. A bank entity’s operating settings: time zone, calendar, queues with their backups, acknowledgement targets, internal due times and who may take which action. Each save is a new version.</Help>
        </section>
      ),
    },
    {
      key: 'rules',
      label: 'Rules',
      badge: '14',
      content: (
        <section className="space-y-4">
          <p className="max-w-3xl text-sm text-fg-muted">The rules section works as today’s Policy page: documents, extraction, facts, review, the rule check and Publish library revision.</p>
          <div className="card p-4 text-sm">
            <p><Pill tone="success">Revision 3 published</Pill> 14 rules · 2026-11-30 11:30 by Ana (PM) · SHA-256 <span className="font-mono text-xs">7c41…e9a0</span></p>
            <p className="mt-2 text-fg-muted">Rule check: 0 fixes waiting, 0 items for you, 1 question for the expert.</p>
            <Link href="#" className="btn btn-secondary mt-3 inline-block">Open the Policy page</Link>
          </div>
          <Help>RULES. The project’s rule library. Tasks cite the rules from a published library revision.</Help>
        </section>
      ),
    },
    {
      key: 'sops',
      label: 'SOPs',
      badge: '5',
      content: (
        <section className="space-y-4" data-sop-library>
          <p className="max-w-3xl text-sm text-fg-muted">The bank’s procedures for this project. Each SOP is a versioned document, approved like a rule and published in the same library revision. A task picks one primary SOP and the conditional SOPs it may branch to.</p>
          <div className="card p-4 text-sm">
            <h3 className="font-semibold">Upload an SOP</h3>
            <p className="text-fg-muted">PDF, Word (.docx), plain text or Markdown. Each upload is kept as an immutable version.</p>
            <div className="mt-3 grid gap-3 md:grid-cols-4">
              <Field label="SOP ID *" hint="For example TRIAGE-01 or ESC-03"><input className="input w-full" placeholder="ESC-05" /></Field>
              <Field label="Title *"><input className="input w-full" placeholder="Customer contact hold" /></Field>
              <Field label="Use *"><select className="input w-full" defaultValue="conditional"><option value="primary">Primary</option><option value="conditional">Conditional</option></select></Field>
              <Field label="File *"><input type="file" className="text-sm" /></Field>
            </div>
            <Field label="Triggered when (conditional SOPs)" hint="The rule or event that sends the agent to this SOP"><input className="input mt-2 w-full" placeholder="R-ESC-05 customer contact would tip off" /></Field>
            <button className="btn btn-primary mt-3" type="button">Upload SOP</button>
          </div>
          <div className="card p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-semibold">SOP library</h3>
              <span className="text-sm text-fg-muted">5 SOPs · 4 approved · library kind “sop”</span>
            </div>
            <Table head={['SOP', 'Use', 'Triggered when', 'Version', 'Status', 'In revision', '']}>
              {SOPS.map((s) => (
                <tr key={s.id} className="border-t border-line" data-sop={s.id}>
                  <Td>
                    <span className="font-mono text-xs font-semibold">{s.id}</span>
                    <span className="block">{s.title}</span>
                    <span className="block text-xs text-fg-muted">{s.file}</span>
                  </Td>
                  <Td><Pill tone={s.use === 'Primary' ? 'brand' : 'info'}>{s.use}</Pill></Td>
                  <Td>{s.trigger}</Td>
                  <Td>v{s.version}</Td>
                  <Td>{s.status === 'Approved' ? <Pill tone="success">Approved</Pill> : <Pill tone="warning">Draft</Pill>}<span className="block text-xs text-fg-muted">{s.by}, {s.at}</span></Td>
                  <Td>{s.inRevision ? `Revision ${s.inRevision}` : <span className="text-fg-muted">Not yet</span>}</Td>
                  <Td>
                    {s.status === 'Draft' ? <button className="btn btn-primary" type="button">Review and approve</button> : <button className="btn btn-secondary" type="button">Upload a new version</button>}
                  </Td>
                </tr>
              ))}
            </Table>
            <p className="mt-3 text-sm text-fg-muted">Approved SOPs go out with the next Publish library revision, together with the rules.</p>
          </div>
          <Help>SOP. A bank-specific procedure, uploaded per project (never part of the template). Primary: the procedure a task follows. Conditional: a procedure the agent switches to when its trigger rule applies, such as ESC-03 urgent referral.</Help>
        </section>
      ),
    },
    {
      key: 'environment',
      label: 'Environment and data',
      content: (
        <section className="space-y-4">
          <p className="max-w-3xl text-sm text-fg-muted">The environment and dataset versions released in Studio for this template. Bind them here; they are qualified and released in Studio only.</p>
          <div className="card p-4 text-sm">
            <Table head={['What', 'Bound version', 'Released in Studio', '']}>
              <tr className="border-t border-line"><Td>Environment: AML case manager and core banking (tools, receipts, clock)</Td><Td>1.2</Td><Td>2026-11-30 09:50</Td><Td><Pill tone="success">Bound</Pill></Td></tr>
              <tr className="border-t border-line"><Td>Dataset: Next Bank AML fixtures (12 base cases, background)</Td><Td>5</Td><Td>2026-11-30 10:05</Td><Td><Pill tone="success">Bound</Pill></Td></tr>
            </Table>
            <p className="mt-3 text-fg-muted">A newer environment (1.3) is released. Binding it is a change to the project; tasks written against 1.2 are checked again.</p>
            <button className="btn btn-secondary mt-2" type="button">Bind environment 1.3</button>
          </div>
          <Help>ENVIRONMENT AND DATA. The simulated systems the agent uses and the case data behind each task. Studio releases them; the project pins one version of each.</Help>
        </section>
      ),
    },
    {
      key: 'rubric',
      label: 'Rubric defaults',
      content: (
        <section className="space-y-4">
          <p className="max-w-3xl text-sm text-fg-muted">The scale the template declares, and the project’s defaults for every new task. Authors write each task’s criteria.</p>
          <div className="card grid gap-4 p-4 md:grid-cols-4">
            <Field label="Scale (from the template)"><input className="input w-full" defaultValue="4 criteria × 25 points" disabled /></Field>
            <Field label="Award"><input className="input w-full" defaultValue="All or zero" disabled /></Field>
            <Field label="Pass mark"><input className="input w-full" defaultValue="75" /></Field>
            <Field label="Critical failures fail the task"><span className="flex items-center gap-2"><input type="checkbox" defaultChecked /> Yes</span></Field>
          </div>
          <Help>RUBRIC DEFAULTS. Set per project from the template’s declared scale. A critical failure fails the task whatever the points.</Help>
        </section>
      ),
    },
  ];

  return (
    <div>
      <Link href="/ux-mock/e021" className="text-sm text-link hover:underline">← Projects</Link>
      <h1 className="mt-2 text-2xl font-semibold">{PROJECT.name}</h1>
      <TemplateBadge />
      <div className="mt-3 rounded border border-line bg-elevated p-3 text-sm" role="note">
        Version {PROJECT.template.newer} of this template is released. <Link href="/ux-mock/e021/move" className="text-link hover:underline">Move to the newer version</Link>
      </div>

      <section className="card mt-6 p-4" data-readiness>
        <h2 className="text-lg font-semibold">Project readiness</h2>
        <p className="text-sm text-fg-muted">{done} of {PROJECT_SECTIONS.length} sections pass. Task authoring opens when all pass.{next ? ` Next: ${next.title}.` : ''}</p>
        <ol className="mt-3 grid gap-2 md:grid-cols-5">
          {PROJECT_SECTIONS.map((s, i) => (
            <li key={s.key} className={`rounded border p-3 text-sm ${s.key === next?.key ? 'border-2 border-primary' : 'border-line'}`}>
              <p className="font-medium">
                <span aria-hidden="true">{s.status === 'done' ? '✓' : `${i + 1}.`}</span> {s.title}
                {s.key === next?.key && <span className="ml-2 rounded bg-primary px-1.5 text-xs text-white">Next</span>}
              </p>
              <p className="mt-1 text-fg-muted">{s.count}</p>
              <a href={`?tab=${s.key}`} className={`btn mt-2 inline-block ${s.key === next?.key ? 'btn-primary' : 'btn-secondary'}`}>Open</a>
            </li>
          ))}
        </ol>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <button className="btn btn-secondary" type="button" disabled>Open task authoring</button>
          <span className="text-fg-muted">Waiting for: SOPs (approve ROUTE-FALLBACK, then publish a library revision).</span>
        </div>
      </section>

      <div className="mt-6">
        <PolicyTabs tabs={tabs} initial={sp.tab && tabs.some((t) => t.key === sp.tab) ? sp.tab : 'profiles'} />
      </div>
    </div>
  );
}
