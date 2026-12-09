import { describe, it, expect } from 'vitest';
import { addDays, equalWindows, sumWindow } from '../windows.js';

describe('equalWindows', () => {
  it('builds equal pre/post windows around the change date', () => {
    const w = equalWindows('2026-08-03', 28, '2026-09-15');
    expect(w.preStart).toBe('2026-07-06');
    expect(w.preEnd).toBe('2026-08-02');
    expect(w.postStart).toBe('2026-08-03');
    expect(w.postEnd).toBe('2026-08-30');
    expect(w.postLen).toBe(28);
    expect(w.alignedDays).toBe(28);
    expect(w.preStartAligned).toBe('2026-07-06');
  });

  it('caps the post window at the data end and shortens pre to match', () => {
    const w = equalWindows('2026-08-03', 28, '2026-08-21');
    expect(w.postEnd).toBe('2026-08-21');
    expect(w.postLen).toBe(19);
    expect(w.alignedDays).toBe(19);
    expect(w.preStartAligned).toBe('2026-07-15');
    expect(w.preEnd).toBe('2026-08-02');
  });

  it('reports zero post days when the change is after the data end', () => {
    const w = equalWindows('2026-08-23', 28, '2026-08-21');
    expect(w.postLen).toBe(0);
  });
});

describe('sumWindow', () => {
  const daily = [
    { date: '2026-08-01', impressions: 100, clicks: 2, ctr: 0.02, position: 5 },
    { date: '2026-08-02', impressions: 0, clicks: 0, ctr: 0, position: 0 },
    { date: '2026-08-03', impressions: 300, clicks: 3, ctr: 0.01, position: 9 },
  ];
  it('sums a date range with impression-weighted position', () => {
    const s = sumWindow(daily, '2026-08-01', '2026-08-03');
    expect(s.impressions).toBe(400);
    expect(s.clicks).toBe(5);
    expect(s.ctr).toBeCloseTo(5 / 400, 6);
    expect(s.position).toBeCloseTo((100 * 5 + 300 * 9) / 400, 6);
    expect(s.daysWithData).toBe(3);
  });
  it('respects inclusive bounds', () => {
    expect(sumWindow(daily, '2026-08-02', '2026-08-02').impressions).toBe(0);
    expect(sumWindow(daily, '2026-08-03', '2026-08-03').impressions).toBe(300);
  });
});

describe('addDays', () => {
  it('shifts ISO dates across month boundaries', () => {
    expect(addDays('2026-08-01', -1)).toBe('2026-07-31');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});
