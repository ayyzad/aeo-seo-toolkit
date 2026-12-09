import { describe, it, expect } from 'vitest';
import { summarizeWeeks, type DailyRow } from '../weekly.js';

function days(from: string, n: number, imp = 100): DailyRow[] {
  const out: DailyRow[] = [];
  const d = new Date(from + 'T00:00:00Z');
  for (let i = 0; i < n; i++) {
    out.push({ date: d.toISOString().slice(0, 10), impressions: imp, clicks: 2, position: 8 });
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

describe('summarizeWeeks', () => {
  it('buckets by Sunday-start week and flags short first/last buckets', () => {
    // 2026-07-29 is a Wednesday; 2026-08-22 is a Saturday → 25 days
    const weeks = summarizeWeeks(days('2026-07-29', 25));
    expect(weeks.map((w) => w.weekStart)).toEqual(['2026-07-26', '2026-08-02', '2026-08-09', '2026-08-16']);
    expect(weeks[0]).toMatchObject({ days: 4, partial: true, partialReason: 'window-start' });
    expect(weeks[1]).toMatchObject({ days: 7, partial: false, impressions: 700 });
    expect(weeks[2].partial).toBe(false);
    // last bucket runs Sun 08-16 → Sat 08-22 = 7 days → complete
    expect(weeks[3]).toMatchObject({ days: 7, partial: false });
  });

  it('marks a short trailing week as trailing', () => {
    // Sunday start, 10 days → second bucket has 3 days
    const weeks = summarizeWeeks(days('2026-08-02', 10));
    expect(weeks).toHaveLength(2);
    expect(weeks[1]).toMatchObject({ days: 3, partial: true, partialReason: 'trailing' });
  });

  it('drops rows inside the lag window and labels the trimmed week as lag', () => {
    const rows = days('2026-08-02', 14); // through 2026-08-15
    const weeks = summarizeWeeks(rows, { lagDays: 3, asOf: '2026-08-15' });
    // cutoff = 08-12 → second week keeps 08-09..08-12 = 4 days
    expect(weeks[1]).toMatchObject({ days: 4, partial: true, partialReason: 'lag' });
    expect(weeks[1].impressions).toBe(400);
  });

  it('computes ctr and average position per bucket', () => {
    const weeks = summarizeWeeks(days('2026-08-02', 7, 50));
    expect(weeks[0].ctr).toBeCloseTo(14 / 350);
    expect(weeks[0].position).toBe(8);
  });

  it('weights position by impressions within a week', () => {
    const weeks = summarizeWeeks([
      { date: '2026-08-02', impressions: 100, clicks: 1, position: 5 },
      { date: '2026-08-03', impressions: 10, clicks: 0, position: 20 },
    ]);
    expect(weeks[0].position).toBeCloseTo((100 * 5 + 10 * 20) / 110, 5); // 6.36, not the plain mean 12.5
  });

  it('returns an empty list for no rows', () => {
    expect(summarizeWeeks([])).toEqual([]);
  });
});
