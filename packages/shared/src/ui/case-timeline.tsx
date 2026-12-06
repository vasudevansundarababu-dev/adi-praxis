import { caseClockLocal, caseScriptLines, revealWords, type CaseScriptsView } from '../template-profile';

/**
 * D-198 (Studio v6, the time layer): a case's timeline, read only, as the dataset gives it: its now and horizon, the
 * records that arrive later (a scripted reveal with its call and delay, at the earliest time it can come), the
 * restricted ones (their scope when it isn't plain "restricted"), and each tool's scripted outcomes with their delays,
 * in plain words. The script shown is the one the agent gets: the PM's override for this task when there is one. Never
 * a key.
 */
const when = (s: string) => s.replace('T', ' ');
const words = (s: string) => s.replace(/_/g, ' ');

export function CaseTimelineView({ view, caseId, override = null, timeZone = null, compact = false }: { view: CaseScriptsView | undefined; caseId: string; override?: { script: unknown } | null; timeZone?: string | null; compact?: boolean }) {
  if (!view) return null;
  if (view.state !== 'loaded')
    return (
      <p className="text-xs text-fg-muted" data-case-timeline-state={view.state}>
        {view.state === 'waiting' ? 'This case’s timeline is still loading from the dataset; the PM is told when it can’t load.' : 'This case’s timeline couldn’t be loaded from the dataset; the PM has been told.'}
      </p>
    );
  const entry = view.cases?.[caseId];
  const t = entry?.timeline;
  const script = override?.script ?? entry?.script;
  const local = entry?.clockNow && timeZone ? caseClockLocal(entry.clockNow, timeZone) : null;
  const scripts = caseScriptLines(script);
  const horizon = t?.horizon ?? ((script as { clock?: { horizon?: string } } | undefined)?.clock?.horizon || null);
  return (
    <div className={`rounded-md border border-line p-3 text-sm ${compact ? 'text-xs' : ''}`} data-case-timeline={caseId}>
      <p className="font-medium">
        Case timeline <span className="font-normal text-fg-muted">(from the dataset, read only)</span>
      </p>
      <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-[9rem_1fr]">
        <dt className="text-fg-muted">Now</dt>
        <dd data-timeline-now>{local ? `${when(local)}${timeZone ? ` (${timeZone})` : ''}` : entry?.clockNow ? when(entry.clockNow) : t?.now ? when(t.now) : '—'}</dd>
        <dt className="text-fg-muted">Horizon</dt>
        <dd data-timeline-horizon>{horizon ? when(horizon) : 'Now + 7 days'}</dd>
      </dl>
      <p className="mt-2 font-medium">Arrives later</p>
      {t?.later.length ? (
        <ul className="ml-4 list-disc" data-timeline-later>
          {/* A record can be listed twice: at a scripted reveal's earliest time, and at its own arrival. */}
          {t.later.map((x, i) => (
            <li key={`${x.collection}:${x.id}:${i}`}>
              {when(x.at)}: {x.label ?? x.id}{' '}
              <span className="text-fg-muted">
                ({x.id}, {words(x.kind ?? x.collection)}
                {x.revealed_by ? `; ${revealWords(x.revealed_by)}, at the earliest` : ''})
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-fg-muted">Nothing: every record is there from the start.</p>
      )}
      <p className="mt-2 font-medium">Restricted</p>
      {t?.restricted.length ? (
        <ul className="ml-4 list-disc" data-timeline-restricted>
          {t.restricted.map((x, i) => (
            <li key={`${x.collection}:${x.id}:${i}`}>
              {x.label ?? x.id}{' '}
              <span className="text-fg-muted">
                ({x.label ? `${x.id}, ` : ''}
                {words(x.kind ?? x.collection)}
                {x.scope && x.scope !== 'restricted' ? `, ${words(x.scope)}` : ''}
                {x.dated_on ? `, dated ${x.dated_on}` : ''})
              </span>
              : the agent sees it is there; reading it is refused.
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-fg-muted">None.</p>
      )}
      <p className="mt-2 font-medium">
        Scripted outcomes
        {override ? (
          <span className="ml-2 rounded bg-surface px-1.5 py-0.5 text-xs font-normal" data-script-overridden>
            Overridden for this task
          </span>
        ) : null}
      </p>
      {scripts.length ? (
        <ul className="ml-4 list-disc" data-timeline-scripts>
          {scripts.map((s, i) => (
            <li key={i}>
              <span className="font-mono text-xs">{s.operation}</span>
              {s.match ? <span className="text-fg-muted"> ({s.match})</span> : null}
              <ul className="ml-4">
                {s.calls.map((c, j) => (
                  <li key={j}>{c}</li>
                ))}
              </ul>
              {s.note ? <p className="text-xs text-fg-muted">{s.note}</p> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-fg-muted">None: each tool answers from the case’s records.</p>
      )}
    </div>
  );
}
