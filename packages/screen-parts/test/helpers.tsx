import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: Array<{ root: Root; host: HTMLElement }> = [];
afterEach(() => {
  for (const m of mounted.splice(0)) { act(() => m.root.unmount()); m.host.remove(); }
});

/** Draws a part into the test page so it can be clicked and typed into. */
export function mount(ui: ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(ui));
  mounted.push({ root, host });
  return {
    host,
    rerender: (next: ReactElement) => act(() => root.render(next)),
    one: <T extends Element = HTMLElement>(selector: string) => {
      const el = host.querySelector<T>(selector);
      if (!el) throw new Error(`Nothing on the screen matches ${selector}`);
      return el;
    },
    all: <T extends Element = HTMLElement>(selector: string) => [...host.querySelectorAll<T>(selector)],
    text: () => host.textContent ?? '',
  };
}

/** The part as markup, with no page. */
export const markup = (ui: ReactElement) => renderToStaticMarkup(ui);

/** A press: the element's own click where it has one (an HTML element), otherwise a click event (an SVG mark). */
export const click = (el: Element) => act(() => { if (typeof (el as HTMLElement).click === 'function') (el as HTMLElement).click(); else el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
export const focusOf = (el: Element) => (typeof (el as HTMLElement).focus === 'function' ? (el as HTMLElement).focus() : undefined);

/** Types into a box the way a person does, so React sees the change. */
export function type(el: Element, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}

export const key = (el: Element, k: string) => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
export const focus = (el: Element) => act(() => { focusOf(el); el.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); });
export const blur = (el: Element) => act(() => { el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); (el as HTMLElement).blur(); });

/** Whether `first` comes before `second` on the screen. */
export const before = (first: Element, second: Element) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

/** Lets promises and timers settle. */
export const settle = async (ms = 0) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };

/** Sends any event the way a person's action would, so React sees the change. */
export const fire = (el: EventTarget, event: Event) => act(() => { el.dispatchEvent(event); });
