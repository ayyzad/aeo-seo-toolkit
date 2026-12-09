import { describe, it, expect } from 'vitest';
import { fmtDate, daysSince, lookbackWindow, adjacentWindows, gscDataEnd, shiftDays } from '../dates.js';

describe('fmtDate', () => {
  it('formats a Date as yyyy-mm-dd (UTC)', () => {
    expect(fmtDate(new Date('2026-07-04T12:34:56Z'))).toBe('2026-07-04');
  });
});

describe('daysSince', () => {
  it('rounds up whole days since a date string', () => {
    const now = new Date('2026-07-11T00:00:00Z').getTime();
    expect(daysSince('2026-07-04', now)).toBe(7);
  });

  it('accepts a Date and a fixed now', () => {
    const now = new Date('2026-07-05T06:00:00Z').getTime();
    expect(daysSince(new Date('2026-07-04T00:00:00Z'), now)).toBe(2); // 1.25 days → ceil 2
  });
});

describe('gscDataEnd', () => {
  it('is today minus the GSC lag, on UTC calendar days', () => {
    const now = new Date('2026-08-23T10:00:00Z');
    expect(fmtDate(gscDataEnd(2, now))).toBe('2026-08-21');
    expect(fmtDate(gscDataEnd(0, now))).toBe('2026-08-23');
    expect(fmtDate(gscDataEnd(-5, now))).toBe('2026-08-23');
  });
});

describe('lookbackWindow', () => {
  it('returns an inclusive `days`-day window ending at `end`', () => {
    const end = new Date('2026-07-04T00:00:00Z');
    const { startDate, endDate } = lookbackWindow(14, end);
    expect(fmtDate(startDate)).toBe('2026-06-21');
    expect(fmtDate(endDate)).toBe('2026-07-04');
    expect((endDate.getTime() - startDate.getTime()) / 86_400_000 + 1).toBe(14);
  });

  it('defaults to ending on the last complete GSC day', () => {
    expect(fmtDate(lookbackWindow(7).endDate)).toBe(fmtDate(gscDataEnd()));
  });

  it('does not mutate the passed end date', () => {
    const end = new Date('2026-07-04T00:00:00Z');
    lookbackWindow(30, end);
    expect(fmtDate(end)).toBe('2026-07-04');
  });
});

describe('adjacentWindows', () => {
  it('makes two equal-length windows with no shared day', () => {
    const end = new Date('2026-07-15T00:00:00Z');
    const { recentStart, recentEnd, priorStart, priorEnd } = adjacentWindows(7, end);
    expect(fmtDate(recentEnd)).toBe('2026-07-15');
    expect(fmtDate(recentStart)).toBe('2026-07-09');
    expect(fmtDate(priorEnd)).toBe('2026-07-08');
    expect(fmtDate(priorStart)).toBe('2026-07-02');
    expect(fmtDate(shiftDays(priorEnd, 1))).toBe(fmtDate(recentStart));
  });

  it('keeps priorStart strictly before priorEnd (regression guard for future-date bug)', () => {
    const { priorStart, priorEnd } = adjacentWindows(7, new Date('2026-07-15T00:00:00Z'));
    expect(priorStart.getTime()).toBeLessThan(priorEnd.getTime());
  });
});
