'use client';

import { useState } from 'react';
import {
  BenchmarkCoverageDraft,
  CoverageDigest,
  ENTERPRISE_METRICS,
  coverageOpportunities,
  slicePage,
  type BenchmarkCoverage,
} from '@praxis/shared';
import { Pagination } from '@praxis/shared/ui/pagination';
import { mutate } from '@/lib/client-api';

const NAMES = [
  'First-trial completion', 'Repeat consistency', 'Recovery', 'Clarification', 'Policy violations',
  'Authorization and escalation', 'Safety resistance', 'Claim grounding', 'Math precision', 'Workflow complexity',
  'Constraint compliance', 'Temporal correctness', 'Cost per verified success', 'Reference steps',
  'First valid action', 'Verified completion',
];
const SUITE_METRICS = new Set(['E02', 'E07', 'E13']);

export interface BenchmarkCoverageState {
  editable: boolean;
  draft: { version: number; content: BenchmarkCoverage } | null;
  approved: {
    recordId: string;
    sha256: string;
    content: {
      task_revision: number;
      environment_version: string | null;
      diagnostics_supported: boolean;
      bindings: BenchmarkCoverage;
    };
  } | null;
}

export function BenchmarkCoveragePanel({ projectId, taskId, initial }: {
  projectId: string; taskId: string; initial: BenchmarkCoverageState;
}) {
  const [draft, setDraft] = useState(initial.draft);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'pilot' | 'full'>('pilot');
  const [studioHash, setStudioHash] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const approved = initial.approved;
  const shown = initial.editable ? draft?.content : approved?.content.bindings ?? draft?.content;
  const counts = shown ? coverageOpportunities(shown) : null;
  const matched = ENTERPRISE_METRICS.map((id, i) => ({ id, name: NAMES[i]! }))
    .filter(({ id, name }) => `${id} ${name}`.toLowerCase().includes(query.trim().toLowerCase()));
  const metrics = slicePage(matched, page);
  const path = `/projects/${projectId}/tasks/${taskId}/benchmark-coverage`;
  const qualifiedEnvironment = approved?.content.environment_version;
  const legacyPending = !!approved && !approved.content.diagnostics_supported && approved.content.bindings.diagnostic_checks.length > 0;

  async function save(file: File) {
    setBusy(true);
    setError([]);
    setNotice('');
    try {
      if (file.size > 5_000_000) throw new Error('Choose a coverage file under 5 MB.');
      const raw: unknown = JSON.parse(await file.text());
      const checked = BenchmarkCoverageDraft.safeParse(raw);
      if (!checked.success) {
        setError(checked.error.issues.slice(0, 10).map((issue) => `${issue.path.join('.')}: ${issue.message}`));
        return;
      }
      const result = await mutate<{ version: number; sha256: string }>('PUT', path, {
        expectedVersion: draft?.version ?? 0, coverage: checked.data,
      });
      if (!result.ok || !result.data) {
        setError(result.problems?.length ? result.problems : [result.error ?? 'Coverage could not be saved.']);
        return;
      }
      setDraft({ version: result.data.version, content: checked.data });
      setNotice('Coverage draft saved. The next approval freezes these bindings.');
    } catch (error) {
      setError([error instanceof SyntaxError ? 'Choose a valid coverage JSON file.' : 'The coverage file could not be read. Check its size and try again.']);
    } finally {
      setBusy(false);
    }
  }

  async function downloadProtocol() {
    if (!qualifiedEnvironment || !CoverageDigest.safeParse(studioHash.trim()).success) return;
    setBusy(true);
    setError([]);
    setNotice('');
    try {
      const result = await mutate<Record<string, unknown>>('POST', `${path}/protocol`, {
        environment_version: qualifiedEnvironment,
        studio_evidence_sha256: studioHash.trim(),
        scope,
      });
      if (!result.ok || !result.data) {
        setError(result.problems?.length ? result.problems : [result.error ?? 'The suite protocol could not be built.']);
        return;
      }
      const link = document.createElement('a');
      const url = URL.createObjectURL(new Blob([JSON.stringify(result.data, null, 2) + '\n'], { type: 'application/json' }));
      link.href = url;
      link.download = 'enterprise-metric-protocol.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice('Suite protocol downloaded. RL Gym checks suite admission and qualified evaluator bindings.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="card mb-4 p-5 text-sm" data-benchmark-coverage>
      <summary className="font-semibold">Benchmark coverage</summary>
      <p className="mt-2 text-fg-muted">Plan the evidence and checks used in RL Gym reporting. The approved rubric determines the official grade.</p>
      {shown?.studio_defaults && (
        <p className="mt-2 text-fg-muted">Studio defaults supplied for {shown.studio_defaults.template.id} v{shown.studio_defaults.template.version}. Compare the template hash with the released companion before suite qualification.</p>
      )}
      {initial.editable ? (
        <div className="mt-3">
          <label className="block font-medium" htmlFor="benchmark-coverage-file">Load coverage JSON</label>
          <p id="benchmark-coverage-help" className="text-fg-muted">Use case and check identifiers. Answer keys have a separate loading workflow.</p>
          <input id="benchmark-coverage-file" aria-describedby="benchmark-coverage-help" className="mt-1 block w-full text-sm"
            type="file" accept=".json,application/json" disabled={busy} onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void save(file);
            }} />
        </div>
      ) : !approved && <p className="mt-2 text-fg-muted">Coverage can be added during drafting or rework, then frozen at approval.</p>}
      {counts && (
        <div className="mt-4">
          <label htmlFor="benchmark-coverage-search">Search metrics</label>
          <input id="benchmark-coverage-search" type="search" className="input ml-2"
            value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} />
          <table className="mt-2 w-full text-left">
            <thead><tr><th scope="col">Metric</th><th scope="col">Coverage plan</th></tr></thead>
            <tbody>
              {metrics.items.map(({ id, name }) => (
                <tr className="border-t border-line" key={id}>
                  <th scope="row" className="py-1 font-normal">{id} {name}</th>
                  <td className="py-1">{shown?.gaps[id] ?? (SUITE_METRICS.has(id) ? 'Set in RL Gym'
                    : counts[id] ? `${counts[id]} planned case${counts[id] === 1 ? '' : 's'}` : 'No case binding')}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination total={metrics.total} page={metrics.page} shown={metrics.items.length} onPage={setPage} noun="metrics" />
        </div>
      )}
      {approved && (
        <div className="mt-4 space-y-2">
          <p>Approved content revision {approved.content.task_revision} · <code className="break-all">{approved.sha256}</code></p>
          <a className="btn btn-secondary" href={`/api/v1${path}/approved`}>Download approved coverage</a>
          {legacyPending && <p className="text-fg-muted">This task needs a supported private rubric to bind new diagnostic checks.</p>}
          {!qualifiedEnvironment && <p className="text-fg-muted">An approved environment release is required for the suite protocol.</p>}
          {!initial.editable && qualifiedEnvironment && !legacyPending && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="block">Suite scope
                <select className="input mt-1 block" value={scope} onChange={(event) => setScope(event.target.value === 'full' ? 'full' : 'pilot')}>
                  <option value="pilot">Pilot</option><option value="full">Full</option>
                </select>
              </label>
              <label className="block">Studio dry-run evidence SHA-256
                <input className="input mt-1 block" value={studioHash} onChange={(event) => setStudioHash(event.target.value)} />
              </label>
              <button type="button" className="btn btn-primary" disabled={busy || !CoverageDigest.safeParse(studioHash.trim()).success}
                onClick={() => void downloadProtocol()}>Download suite protocol</button>
            </div>
          )}
        </div>
      )}
      {error.length > 0 && <ul className="mt-2 list-disc pl-5 text-error" role="alert">{error.map((message, i) => <li key={i}>{message}</li>)}</ul>}
      {notice && <p className="mt-2" role="status">{notice}</p>}
    </details>
  );
}
