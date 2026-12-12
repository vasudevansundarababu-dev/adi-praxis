'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Button, controlBox, cx } from '../ui';
import { HelpMascot } from './help-mascot';

/** What the help knows: the screen, the tab and the field the person is on. */
export interface HelpContext {
  screen: string;
  tab?: string;
  /** The id and label of the field the person is on, when there is one. */
  fieldId?: string;
  fieldLabel?: string;
}

/** Where the person is, as the help's heading: "Help · Procedure steps · Rule it relies on". */
export const helpHeading = (c: HelpContext) => ['Help', c.tab ?? c.screen, c.fieldLabel].filter(Boolean).join(' · ');

interface Props {
  context: HelpContext;
  /** What the help says for this place: what to enter, what not to enter, what is required. */
  children?: ReactNode;
  /**
   * Asks the in-app model a question. The product makes the call; this widget is given only the question and the
   * context, and gets back words. It has no way to fill, save, submit or judge.
   */
  onAsk?: (question: string, context: HelpContext) => Promise<string>;
}

/** Follows the field the person is on, from the `data-field` mark every control carries. */
export function useFieldInFocus(): { fieldId?: string; fieldLabel?: string } {
  const [at, setAt] = useState<{ fieldId?: string; fieldLabel?: string }>({});
  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      const field = (e.target as HTMLElement | null)?.closest?.('[data-field]');
      if (!field) return;
      const label = field.querySelector('label, legend')?.textContent?.replace(/\s*\*.*$/, '').trim();
      setAt({ fieldId: field.getAttribute('data-field') ?? undefined, fieldLabel: label || undefined });
    };
    document.addEventListener('focusin', onFocus);
    return () => document.removeEventListener('focusin', onFocus);
  }, []);
  return at;
}

/**
 * 5.17 Floating help. The same approved floating icon, in the same corner, on every SME screen. It sits above the
 * Save bar and never covers it. On a desktop it opens as a card above the icon; on a phone, as a sheet from the bottom.
 * It explains. It never fills, saves, submits or judges.
 */
export function FloatingHelp({ context, children, onAsk }: Props) {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<{ state: 'none' | 'asking' | 'answered' | 'failed'; words?: string }>({ state: 'none' });
  const ask = async () => {
    const q = question.trim();
    if (!q || !onAsk) return;
    setAnswer({ state: 'asking' });
    try { setAnswer({ state: 'answered', words: await onAsk(q, context) }); }
    catch { setAnswer({ state: 'failed', words: 'The help could not answer just now. Your work is not affected. Try again in a moment.' }); }
  };
  return (
    <div data-widget="floating-help">
      {open ? (
        <section data-help-panel data-phone-form="sheet-from-bottom" aria-label={helpHeading(context)} className={cx('fixed inset-x-0 bottom-32 z-40 flex max-h-96 flex-col gap-3 overflow-y-auto rounded-t-2xl border border-line bg-panel p-4 font-sans text-base text-ink shadow-panel', 'sm:inset-x-auto sm:bottom-44 sm:right-6 sm:w-96 sm:rounded-xl sm:text-sm')}>
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display text-base font-semibold">{helpHeading(context)}</h2>
            <Button data-action="close-help" onClick={() => setOpen(false)}>Close</Button>
          </div>
          {children}
          {onAsk ? (
            <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
              <label htmlFor="help-question" className="font-semibold">Ask about this {context.fieldLabel ? 'field' : 'screen'}</label>
              <input id="help-question" type="text" className={cx(controlBox, 'w-full')} value={question} onChange={(e) => setQuestion(e.target.value)} />
              <div><Button type="submit" disabled={answer.state === 'asking'}>Ask</Button></div>
            </form>
          ) : null}
          {answer.state === 'asking' ? <p role="status" data-help-progress>Finding an answer for this {context.fieldLabel ? 'field' : 'screen'}…</p> : null}
          {answer.state === 'answered' ? <p role="status" data-help-answer>{answer.words}</p> : null}
          {answer.state === 'failed' ? <p role="alert" className="font-semibold text-problem">{answer.words}</p> : null}
          <p className="text-muted">I explain. I do not fill, save or submit.</p>
        </section>
      ) : null}
      {/* On a phone the open sheet takes the icon's place; Close brings the icon back. */}
      <div data-help-icon className={open ? 'hidden sm:block' : undefined}><HelpMascot expanded={open} onOpen={() => setOpen((o) => !o)} /></div>
    </div>
  );
}
