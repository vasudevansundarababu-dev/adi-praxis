import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { checkErrorMessage, SimilarityUnavailable } from '@/components/work/submit-panel';
import { a11yProblems } from '../test/a11y';

/**
 * D-164 (the UC2–UC4 rehearsal, 1 Dec 2026): "Run checks" said only "Could not run the checks. Try again." when the
 * duplicate check's embedding call failed, and the task's own checks were lost with it. Now the checks come back with a
 * note, and a failed check says the service's reason when it gives one. Submitting still waits for the duplicate check.
 */
describe('D-164: checks when the duplicate check is unavailable', () => {
  it('shows the note as a status message, accessibly', () => {
    const html = renderToStaticMarkup(<SimilarityUnavailable message="The duplicate check is unavailable right now, so similar tasks are not shown. Your other checks ran." />);
    expect(html).toContain('role="status"');
    expect(html).toContain('data-similarity-unavailable');
    expect(html).toContain('Your other checks ran.');
    expect(a11yProblems(html)).toEqual([]);
  });

  it('a failed check says the service’s reason when it gives one, else a plain retry', () => {
    expect(checkErrorMessage({ error: 'RATE_LIMITED', message: 'Too many requests. Wait a minute and try again.' })).toBe('Too many requests. Wait a minute and try again.');
    expect(checkErrorMessage({ error: 'INTERNAL', message: 'Something went wrong' })).toBe('Could not run the checks. Try again.');
    expect(checkErrorMessage({ error: 'INTERNAL' })).toBe('Could not run the checks. Try again.');
    expect(checkErrorMessage({ message: '   ' })).toBe('Could not run the checks. Try again.');
    expect(checkErrorMessage(null)).toBe('Could not run the checks. Try again.');
    expect(checkErrorMessage('not json')).toBe('Could not run the checks. Try again.');
  });
});
