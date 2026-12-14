import { describe, expect, it } from 'vitest';
import { findSensitive } from '../src/candidate/sensitive';
import { scanSource } from '../src/tasks/drafting/source-text';

const kinds = (s: string) => findSensitive(s).map((m) => m.kind);

describe('D-74: the passport check needs a number, not the words', () => {
  it('passes a procedure that only names the field', () => {
    const line = 'for a non-US person a passport number and issuing country, an alien identification card number, or another government-issued document';
    expect(kinds(line)).not.toContain('PASSPORT_NUMBER');
    expect(kinds('Record the passport number and expiry date.')).not.toContain('PASSPORT_NUMBER');
    expect(scanSource(`Intro\n${line}\nEnd`).flags).toEqual([]);
  });
  it('still catches a real-looking passport number', () => {
    expect(kinds('passport number 533380006')).toContain('PASSPORT_NUMBER');
    expect(kinds('Passport no. X1234567')).toContain('PASSPORT_NUMBER');
    expect(kinds('passport: AB123456')).toContain('PASSPORT_NUMBER');
    expect(scanSource('Customer passport number 533380006 on file').flags.map((f) => f.kind)).toContain('PASSPORT_NUMBER');
  });
});
