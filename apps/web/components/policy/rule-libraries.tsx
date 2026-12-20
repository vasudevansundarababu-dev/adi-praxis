'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, LongTextBox, Message, PickList, SidePanel, StatusPill, Table, TextBox, type Row } from '@praxis/screen-parts';
import { refuseMessageText } from '@praxis/screen-parts';
import { mutate } from '@/lib/client-api';

/**
 * 20 Dec 2026 (owner): Admin → Rule libraries. The client's libraries, each a record with a name and a description and
 * no template, project or budget. The Admin creates one, or moves a project's own imported library into one (the same
 * rules, versions, approvals and revisions; nothing is copied). PMs read. Standard widgets only.
 */
export type RuleLibraryEntry = {
  id: string; name: string; description: string; scopeId: string;
  movedFrom: { projectId: string; name: string | null } | null;
  createdBy: string; createdAt: string;
  counts: { rules: number; approved: number; draft: number; excluded: number };
  lastImport: { fileLibraryId: string; rules: number; at: string } | null;
  published: { revision: number; sha256: string; rules: number; at: string } | null;
  revisions: number[];
  namedBy: { projectId: string; name: string; revision: number | null; confirmed: boolean }[];
};
export type MovableProject = {
  projectId: string; projectName: string; fileLibraryId: string; lastImportAt: string;
  counts: { rules: number; approved: number; draft: number; excluded: number }; revision: number | null;
};

const plain = (e: string | null) => (!e ? 'The server could not finish this. Nothing was changed; try again.' : refuseMessageText(e) ? `The server could not finish this (${e.trim() || 'no detail'}). Nothing was changed; try again.` : e);
const day = (iso: string) => new Date(iso).toLocaleString();

export function RuleLibraries({ libraries, movable, isAdmin }: { libraries: RuleLibraryEntry[]; movable: MovableProject[]; isAdmin: boolean }) {
  const router = useRouter();
  const [panel, setPanel] = useState<'create' | 'move' | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [project, setProject] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const open = (p: 'create' | 'move') => { setPanel(p); setName(''); setDescription(''); setProject(''); setError(null); };
  async function save() {
    setPending(true); setError(null); setNote(null);
    const r = panel === 'create'
      ? await mutate<{ id: string; name: string }>('POST', '/rule-libraries', { name, description })
      : await mutate<{ id: string; name: string; summary: string }>('POST', '/rule-libraries/moves', { projectId: project, name, description });
    setPending(false);
    if (!r.ok || !r.data) { setError(plain(r.error)); return; }
    const data = r.data as { id: string; name: string; summary?: string };
    setNote(data.summary ? `Moved. ${data.summary}` : `"${data.name}" created. Open it to import a library file.`);
    setPanel(null);
    router.refresh();
  }

  const rows: Row[] = libraries.map((l) => ({
    id: l.id,
    values: {
      name: l.name, description: l.description || '—', approved: l.counts.approved, draft: l.counts.draft, excluded: l.counts.excluded,
      lastImport: l.lastImport ? `${day(l.lastImport.at)} · ${l.lastImport.rules} rules` : 'None yet',
      published: l.published ? `Revision ${l.published.revision}` : 'Not published',
      named: l.namedBy.length ? l.namedBy.map((p) => p.name).join(', ') : 'No project yet',
    },
  }));
  const chosen = movable.find((m) => m.projectId === project) ?? null;

  return <section className="grid gap-4" data-screen="rule-libraries">
    {note && <Message kind="information" title={note} />}
    {error && !panel && <Message kind="error" title={error} />}
    {!isAdmin && <Message kind="information" title="The Admin creates, imports, approves and publishes rule libraries. You can read them here, and name one in a project's Setup." />}
    {isAdmin && <div className="flex flex-wrap gap-2">
      <Button look="main" onClick={() => open('create')}>Create a library</Button>
      <Button disabled={!movable.length} onClick={() => open('move')}>Move a project's library here</Button>
    </div>}
    {isAdmin && movable.length > 0 && <Message kind="information" title={`${movable.length} project${movable.length === 1 ? ' holds' : 's hold'} an imported library of its own: ${movable.map((m) => m.projectName).join(', ')}. Move it here so other projects can name it.`} />}
    <Table title="Rule libraries" emptyText={isAdmin ? 'No rule library yet. Create one, then import a library file into it.' : 'No rule library yet. The Admin creates them.'}
      columns={[
        { id: 'name', label: 'Library', searchable: true, sortable: true }, { id: 'description', label: 'Description', searchable: true },
        { id: 'approved', label: 'Approved', number: true }, { id: 'draft', label: 'Draft', number: true }, { id: 'excluded', label: 'Excluded', number: true },
        { id: 'lastImport', label: 'Last import' }, { id: 'published', label: 'Published', sortable: true }, { id: 'named', label: 'Named by' },
      ]}
      rows={rows}
      draw={(row, col) => col.id === 'name' ? <a className="underline" href={`/rule-libraries/${row.id}`}>{String(row.values.name)}</a>
        : col.id === 'published' ? <StatusPill look={row.values.published === 'Not published' ? 'attention' : 'good'}>{String(row.values.published)}</StatusPill> : undefined}
      rowActions={[{ label: 'Open', onAction: (row) => router.push(`/rule-libraries/${row.id}`) }]} />
    {panel && <SidePanel title={panel === 'create' ? 'Create a rule library' : "Move a project's library here"} onClose={() => setPanel(null)}>
      {error && <Message kind="error" title={error} />}
      {panel === 'move' && <>
        <PickList id="move-project" label="Project holding the library" required value={project} onChange={(v) => { setProject(v); const m = movable.find((x) => x.projectId === v); if (m && !name) setName(m.fileLibraryId); }}
          choices={[{ value: '', label: 'Choose a project' }, ...movable.map((m) => ({ value: m.projectId, label: `${m.projectName} · ${m.counts.rules} rules · ${m.revision ? `revision ${m.revision}` : 'not published'}` }))]} />
        {chosen && <p className="text-sm">The library keeps its {chosen.counts.rules} rules ({chosen.counts.approved} approved, {chosen.counts.draft} draft, {chosen.counts.excluded} excluded), their versions and approvals, and {chosen.revision ? `revisions 1 to ${chosen.revision}` : 'no published revision yet'}. Nothing is copied or changed. After the move, {chosen.projectName}'s own library screen is read-only and points here, and its Setup names this library.</p>}
      </>}
      <TextBox id="library-name" label="Name" required value={name} onChange={setName} limit={120} />
      <LongTextBox id="library-description" label="Description" value={description} onChange={setDescription} limit={2000} help="What the library holds and where its rules come from." />
      <Button look="main" disabled={pending || !name.trim() || (panel === 'move' && !project)} onClick={save}>{panel === 'create' ? 'Create' : 'Move'}</Button>
    </SidePanel>}
  </section>;
}

/** The header of one library's page: what it is, where it came from and which projects name it. */
export function RuleLibraryHeader({ library }: { library: RuleLibraryEntry }) {
  return <div className="grid gap-2 text-sm" data-library={library.name}>
    {library.description && <p>{library.description}</p>}
    <p className="text-fg-muted">
      {library.movedFrom ? `Moved from the project ${library.movedFrom.name ?? ''} by ${library.createdBy}, ${day(library.createdAt)}.` : `Created by ${library.createdBy}, ${day(library.createdAt)}.`}
      {library.published ? ` Published revisions: ${[...library.revisions].reverse().join(', ')}.` : ''}
    </p>
    <p>
      <strong>Named by:</strong>{' '}
      {library.namedBy.length ? library.namedBy.map((p, i) => <span key={p.projectId}>{i ? ', ' : ''}<a className="underline" href={`/projects/${p.projectId}?tab=setup`}>{p.name}</a>{p.revision ? ` (revision ${p.revision}${p.confirmed ? ', confirmed' : ''})` : ''}</span>) : 'no project yet'}
    </p>
  </div>;
}
