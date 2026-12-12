import { describe, expect, it } from 'vitest';
import { formatBytes, formatDate, formatDateTime, formatTime, parseDate } from '../src';

describe('REQ-C06 one date format, 12 Dec 2026; a time always with its zone', () => {
  it('shows a date as day, short month, four-digit year', () => {
    expect(formatDate('2026-12-12')).toBe('12 Dec 2026');
    expect(formatDate('2026-04-01')).toBe('01 Apr 2026');
    expect(formatDate('2027-01-31')).toBe('31 Jan 2027');
  });
  it('shows nothing for something that is not a real date', () => {
    for (const bad of ['', null, undefined, '2026-02-30', '12/12/2026', 'tomorrow']) expect(formatDate(bad)).toBe('');
  });
  it('reads a typed date in the common ways and gives the same stored value', () => {
    for (const typed of ['12 Dec 2026', '12 December 2026', '12 dec 2026', '12/12/2026', '12-12-2026', '2026-12-12', ' 12 Dec 2026 ']) expect(parseDate(typed), typed).toBe('2026-12-12');
    expect(parseDate('1 Apr 2026')).toBe('2026-04-01');
  });
  it('refuses a typed date that does not exist', () => {
    for (const typed of ['30 Feb 2026', '12 Foo 2026', '2026', 'soon', '32/01/2026']) expect(parseDate(typed), typed).toBeNull();
  });
  it('shows a time with its zone, and refuses to show one without', () => {
    expect(formatTime('14:02', 'Asia/Kolkata')).toBe('14:02 Asia/Kolkata');
    expect(() => formatTime('14:02', '')).toThrow(/time zone/);
    expect(() => formatDateTime(new Date(), ' ')).toThrow(/time zone/);
  });
  it('shows a moment in the zone given, in the one date format', () => {
    expect(formatDateTime('2026-12-12T08:32:00Z', 'Asia/Kolkata')).toBe('12 Dec 2026, 14:02 Asia/Kolkata');
    expect(formatDateTime('2026-12-12T23:30:00Z', 'Asia/Kolkata')).toBe('13 Dec 2026, 05:00 Asia/Kolkata');
    expect(formatDateTime('2026-12-12T08:32:00Z', 'UTC')).toBe('12 Dec 2026, 08:32 UTC');
  });
  it('shows a file size in words', () => {
    expect(formatBytes(512)).toBe('512 bytes');
    expect(formatBytes(20 * 1024 * 1024)).toBe('20 MB');
  });
});
