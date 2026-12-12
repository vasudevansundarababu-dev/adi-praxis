'use client';

import type { ReactNode } from 'react';
import { LongTextBox } from '../controls/text';
import { cx, focusRing, panel, smallLabel } from '../ui';
import { StatusPill } from './status-pill';

/** 5.7 Judgement control. For a person judging a proposed value or a result. */
export const JUDGEMENT_CHOICES = [
  { value: 'correct', label: 'Correct' },
  { value: 'change', label: 'Change' },
  { value: 'exclude', label: 'Exclude' },
] as const;

export interface Judgement {
  /** Empty until the person chooses. There is never a default. */
  choice: string;
  /** The reason, asked for when the choice needs one. */
  reason: string;
}

interface Props {
  /** An id unique on the screen, used to tie the choices together. */
  id: string;
  /** What is being judged: the part of the task or the result. */
  what: string;
  /** The thing judged. */
  value: ReactNode;
  /** Where it came from. */
  source: string;
  /** Shown as Proposed until judged, when the AI filled it in. */
  proposed?: boolean;
  judgement: Judgement;
  onJudge: (judgement: Judgement) => void;
  /** The field that opens on Change. */
  changeField?: ReactNode;
  /** Whether a replacement value has been given. Change does not count as judged until it has. */
  replacementGiven?: boolean;
  /** The choices. Correct, Change, Exclude unless a fixed screen gives its own. */
  choices?: ReadonlyArray<{ value: string; label: string }>;
  /** Which choices ask for a reason. Exclude unless stated. */
  reasonFor?: string[];
  /** Who judged and when, once judged. */
  judgedBy?: string;
  judgedAt?: string;
  /** When set, the judgement can no longer be changed, with this reason. */
  lockedWhy?: string;
}

/**
 * Nothing counts as judged until the person chooses. Only these count: Correct; Change, once a replacement value
 * exists; Exclude (or any choice that asks for a reason), once the reason is given. A choice that is not one of the
 * choices offered never counts.
 */
export function isJudged(j: Judgement, rules: { choices?: ReadonlyArray<{ value: string }>; reasonFor?: string[]; replacementGiven?: boolean } = {}): boolean {
  const choices = rules.choices ?? JUDGEMENT_CHOICES;
  const reasonFor = rules.reasonFor ?? ['exclude'];
  if (!choices.some((c) => c.value === j.choice)) return false;
  if (j.choice === 'change' && !rules.replacementGiven) return false;
  if (reasonFor.includes(j.choice) && j.reason.trim() === '') return false;
  return true;
}

export function JudgementControl(p: Props) {
  const choices = p.choices ?? JUDGEMENT_CHOICES;
  const reasonFor = p.reasonFor ?? ['exclude'];
  const judged = isJudged(p.judgement, { choices, reasonFor, replacementGiven: p.replacementGiven });
  return (
    <section data-widget="judgement" data-judged={judged ? 'true' : 'false'} className={cx(panel, 'flex w-full min-w-0 flex-col gap-3 p-4 font-sans text-base text-ink sm:text-sm')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-base font-semibold">{p.what}</h3>
        {judged
          ? <StatusPill look="good">Judged{p.judgedBy ? ` by ${p.judgedBy}` : ''}{p.judgedAt ? `, ${p.judgedAt}` : ''}</StatusPill>
          : <StatusPill look={p.proposed ? 'proposed' : 'neutral'}>{p.proposed ? 'Proposed' : 'Not judged'}</StatusPill>}
      </div>
      <div data-judged-thing>{p.value}</div>
      <p><span className={smallLabel}>Where it came from </span>{p.source}</p>
      <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0" disabled={Boolean(p.lockedWhy)}>
        <legend className="font-semibold">Your judgement</legend>
        <div role="radiogroup" className="flex flex-col sm:flex-row sm:flex-wrap sm:gap-4">
          {choices.map((c) => (
            <label key={c.value} className="flex min-h-11 cursor-pointer items-center gap-3 sm:min-h-8">
              <input type="radio" className={cx('size-5 shrink-0 accent-action sm:size-4', focusRing)} name={`judgement-${p.id}`} value={c.value} checked={p.judgement.choice === c.value} onChange={() => p.onJudge({ choice: c.value, reason: p.judgement.reason })} />
              {c.label}
            </label>
          ))}
        </div>
        {p.lockedWhy ? <p className="text-muted">{p.lockedWhy}</p> : null}
      </fieldset>
      {p.judgement.choice === 'change' && p.changeField ? <div data-change-field>{p.changeField}</div> : null}
      {reasonFor.includes(p.judgement.choice) ? (
        <LongTextBox id={`judgement-${p.id}-reason`} label="Reason" required help="Say why, in a sentence." value={p.judgement.reason} offReason={p.lockedWhy} onChange={(reason) => p.onJudge({ choice: p.judgement.choice, reason })} />
      ) : null}
      {!judged ? <p data-not-judged-why className="text-muted">{p.judgement.choice === 'change' && !p.replacementGiven ? 'Change does not count until you give the value to use in its place.' : reasonFor.includes(p.judgement.choice) ? 'This does not count until you give the reason.' : 'Nothing counts as judged until you choose.'}</p> : null}
    </section>
  );
}
