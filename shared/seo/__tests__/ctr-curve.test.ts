import { describe, it, expect } from 'vitest';
import { buildCtrCurve, expectedCtr, belowCurve, MIN_BUCKET_IMPRESSIONS } from '../ctr-curve.js';

const rows = [
  { position: 1.2, impressions: 200, clicks: 60 }, // bucket 1: 30%
  { position: 2.1, impressions: 100, clicks: 15 }, // bucket 2: 15%
  { position: 4.0, impressions: 100, clicks: 8 }, // 4–5
  { position: 4.9, impressions: 100, clicks: 4 }, // 4–5 → 6%
  { position: 8.0, impressions: 10, clicks: 1 }, // 6–10 (thin)
  { position: 0, impressions: 50, clicks: 0 }, // ignored
];

describe('ctr curve', () => {
  it('buckets by position with impressions-weighted CTR', () => {
    const curve = buildCtrCurve(rows);
    const b45 = curve.buckets.find((b) => b.label === '4–5')!;
    expect(b45.impressions).toBe(200);
    expect(b45.ctr).toBeCloseTo(0.06);
    expect(b45.n).toBe(2);
    expect(curve.totalImpressions).toBe(510);
  });

  it('returns null for thin buckets and the curve value otherwise', () => {
    const curve = buildCtrCurve(rows);
    expect(expectedCtr(curve, 1.0)).toBeCloseTo(0.3);
    expect(expectedCtr(curve, 8)).toBeNull(); // 10 impressions < MIN_BUCKET_IMPRESSIONS
    expect(expectedCtr(curve, 40)).toBeNull(); // empty bucket
    expect(MIN_BUCKET_IMPRESSIONS).toBe(30);
  });

  it('lists pages below ratio × expected, sorted by lost clicks', () => {
    const curve = buildCtrCurve(rows);
    const pages = [
      { slug: 'fine', position: 1.1, impressions: 300, clicks: 80, ctr: 80 / 300 },
      { slug: 'waste-big', position: 1.3, impressions: 1000, clicks: 50, ctr: 0.05 },
      { slug: 'waste-small', position: 2.0, impressions: 200, clicks: 5, ctr: 0.025 },
      { slug: 'too-few', position: 1.0, impressions: 20, clicks: 0, ctr: 0 },
      { slug: 'no-curve', position: 9, impressions: 500, clicks: 0, ctr: 0 },
    ];
    const below = belowCurve(pages, curve, { ratio: 0.5, minImpressions: 100 });
    expect(below.map((b) => b.page.slug)).toEqual(['waste-big', 'waste-small']);
    expect(below[0].lostClicks).toBe(250); // (0.30 − 0.05) × 1000
    expect(below[0].expected).toBeCloseTo(0.3);
    expect(below[1].lostClicks).toBe(25); // (0.15 − 0.025) × 200
  });
});
