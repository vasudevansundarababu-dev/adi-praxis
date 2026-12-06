'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { mutate } from '@/lib/client-api';

type VersionRef = {
  templateId: string;
  version: number;
  profileId: string | null;
  publishedAt: string | null;
};
type RlRef = { id: string; version: number; channel: string | null } | null;
export interface TemplateMoveState {
  current: VersionRef;
  successor: VersionRef | null;
  canMove: boolean;
  reasons: string[];
  differences: string[];
  tasks: { taskId: string; title: string; recordId: string }[];
  waiting: { taskId: string; title: string; recordId: string }[];
  rlgym: { current: RlRef; successor: RlRef };
}

const rlLabel = (r: RlRef) => (r ? `${r.id} v${r.version}${r.channel === 'test' ? ' (test channel only)' : ''}` : 'not activated in RL Gym');

/** The help shown with the button (D-131). */
export const TEMPLATE_MOVE_HELP =
  'Moves this project to a newer published version of the same template, without any work from the SMEs. It is offered only when the newer version is the same use case: the same form fields, the same rubric criteria and the same environment, with fixes only (help text, the form’s id, limits). The SMEs’ approved answers are carried word for word and keep their authorship; rules, documents and rule approvals don’t change, and every earlier approved record stays. Each carried task then waits in Reviews: approving it writes its record on the newer version. Example: KYC Judgment v1 version 4 → 6 (only the S4 help text and the tool-call limit changed) carries “Review retail deposit account application” as it is, and it waits for your approval.';

/** Admin only, on the project page: "Move to the newer version" of the same use case (owner, 28 Nov 2026; D-131). */
export function TemplateMovePanel({ projectId, state }: { projectId: string; state: TemplateMoveState }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  if (!state.successor) {
    // After a move: the carried tasks wait for a person's approval on this version.
    if (!state.waiting.length) return null;
    return (
      <section aria-labelledby="template-moved" className="card mb-4 p-4" data-template-moved>
        <h2 id="template-moved" className="text-lg font-semibold">
          Moved to version {state.current.version}
        </h2>
        <p role="status" className="mt-1 text-sm">
          {state.waiting.length} carried task{state.waiting.length === 1 ? '' : 's'} wait{state.waiting.length === 1 ? 's' : ''} for your approval on version {state.current.version}. Approving writes the
          task’s record on this version; the earlier record stays. RL Gym: {rlLabel(state.rlgym.current)}.
        </p>
        <ul className="mt-2 list-disc pl-5 text-sm">
          {state.waiting.map((t) => (
            <li key={t.taskId}>
              <a className="underline" href={`/projects/${projectId}?tab=tasks`}>
                {t.title}
              </a>{' '}
              <span className="text-fg-muted">(carried from record {t.recordId.slice(0, 8)})</span>
            </li>
          ))}
        </ul>
      </section>
    );
  }
  const s = state.successor;
  async function move() {
    setPending(true);
    setError(null);
    const res = await mutate<{ outcome: string; tasks: { title: string }[] }>('POST', `/projects/${projectId}/template-move`, { toTemplateId: s.templateId });
    setPending(false);
    setConfirming(false);
    if (!res.ok) return setError(res.error);
    setDone(
      res.data?.outcome === 'already_moved'
        ? `Already on version ${s.version}.`
        : `Moved to version ${s.version}. ${res.data?.tasks.length ?? 0} task${res.data?.tasks.length === 1 ? '' : 's'} now wait${res.data?.tasks.length === 1 ? 's' : ''} for your approval in Reviews.`,
    );
    router.refresh();
  }
  return (
    <section aria-labelledby="template-move" className="card mb-4 p-4" data-template-move>
      <h2 id="template-move" className="text-lg font-semibold">
        Newer template version: version {s.version}
      </h2>
      <p className="mt-1 max-w-3xl text-sm text-fg-muted">{TEMPLATE_MOVE_HELP}</p>
      <dl className="mt-3 grid max-w-3xl grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-fg-muted">Now</dt>
        <dd>
          Version {state.current.version} · RL Gym: {rlLabel(state.rlgym.current)}
        </dd>
        <dt className="text-fg-muted">Newer</dt>
        <dd>
          Version {s.version} · RL Gym: {rlLabel(state.rlgym.successor)}
        </dd>
      </dl>
      {state.differences.length > 0 && (
        <>
          <h3 className="mt-3 text-sm font-medium">What differs</h3>
          <ul className="list-disc pl-5 text-sm" data-move-differences>
            {state.differences.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
        </>
      )}
      {state.canMove ? (
        <>
          <h3 className="mt-3 text-sm font-medium">Carried forward ({state.tasks.length})</h3>
          <ul className="list-disc pl-5 text-sm">
            {state.tasks.map((t) => (
              <li key={t.taskId}>
                {t.title} <span className="text-fg-muted">(from approved record {t.recordId.slice(0, 8)})</span>
              </li>
            ))}
          </ul>
          {!confirming ? (
            <button type="button" className="btn btn-primary mt-3" disabled={pending} onClick={() => setConfirming(true)}>
              Move to the newer version
            </button>
          ) : (
            <div className="mt-3 rounded-md border border-line p-3 text-sm" role="group" aria-label="Confirm the move">
              <p>
                Move this project to version {s.version}? {state.tasks.length} approved task{state.tasks.length === 1 ? '' : 's'} will wait for your approval again; nothing is lost and the SMEs do
                nothing.
              </p>
              <div className="mt-2 flex gap-2">
                <button type="button" className="btn btn-primary" disabled={pending} onClick={() => void move()}>
                  {pending ? 'Moving…' : `Yes, move to version ${s.version}`}
                </button>
                <button type="button" className="btn btn-secondary" disabled={pending} onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <button type="button" className="btn btn-primary mt-3" disabled aria-describedby="template-move-why">
            Move to the newer version
          </button>
          <div id="template-move-why" className="mt-2 text-sm" data-move-reasons>
            <p className="font-medium">Why it can’t move:</p>
            <ul className="list-disc pl-5">
              {state.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </div>
        </>
      )}
      {done && (
        <p role="status" className="mt-2 text-sm">
          {done}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-error">
          {error}
        </p>
      )}
    </section>
  );
}
