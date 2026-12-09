/**
 * Expected-CTR curve from our own GSC rows.
 *
 * A fixed "CTR < 1%" threshold calls a position-18 page wasteful and a
 * position-2 page at 3% fine. Bucketing our own query rows by position gives
 * the CTR this site actually earns at each rank, so "below curve" means
 * "underperforming pages that rank the same", and the gap converts to clicks.
 */

export interface CtrBucket {
  label: string;
  min: number;
  max: number;
  impressions: number;
  clicks: number;
  /** Impressions-weighted CTR (0–1) */
  ctr: number;
  /** Rows contributing */
  n: number;
}

export interface CtrCurve {
  buckets: CtrBucket[];
  totalImpressions: number;
}

/** [label, min inclusive, max exclusive] over average position */
export const CTR_BUCKET_EDGES: Array<[string, number, number]> = [
  ['1', 0, 1.5],
  ['2', 1.5, 2.5],
  ['3', 2.5, 3.5],
  ['4–5', 3.5, 5.5],
  ['6–10', 5.5, 10.5],
  ['11–20', 10.5, 20.5],
  ['21+', 20.5, Infinity],
];

/** A bucket needs this many impressions before its CTR is an expectation. */
export const MIN_BUCKET_IMPRESSIONS = 30;

export function buildCtrCurve(
  rows: Array<{ position: number; impressions: number; clicks: number }>,
): CtrCurve {
  const buckets: CtrBucket[] = CTR_BUCKET_EDGES.map(([label, min, max]) => ({
    label,
    min,
    max,
    impressions: 0,
    clicks: 0,
    ctr: 0,
    n: 0,
  }));
  let totalImpressions = 0;
  for (const r of rows) {
    if (!(r.impressions > 0) || !(r.position > 0)) continue;
    const b = buckets.find((x) => r.position >= x.min && r.position < x.max);
    if (!b) continue;
    b.impressions += r.impressions;
    b.clicks += r.clicks;
    b.n++;
    totalImpressions += r.impressions;
  }
  for (const b of buckets) b.ctr = b.impressions > 0 ? b.clicks / b.impressions : 0;
  return { buckets, totalImpressions };
}

/** Expected CTR at `position`, or null when the bucket is too thin to say. */
export function expectedCtr(curve: CtrCurve, position: number): number | null {
  const b = curve.buckets.find((x) => position >= x.min && position < x.max);
  if (!b || b.impressions < MIN_BUCKET_IMPRESSIONS) return null;
  return b.ctr;
}

export interface BelowCurvePage<T> {
  page: T;
  expected: number;
  /** actual / expected, 0–1 */
  ratio: number;
  /** Clicks the page would have earned at the curve's CTR, minus actual */
  lostClicks: number;
}

/**
 * Pages earning less than `ratio` × the CTR of pages at the same position.
 * Sorted by clicks lost, the number that says which fix is worth doing.
 */
export function belowCurve<T extends { position: number; impressions: number; clicks: number; ctr: number }>(
  pages: T[],
  curve: CtrCurve,
  opts: { ratio?: number; minImpressions?: number } = {},
): Array<BelowCurvePage<T>> {
  const ratio = opts.ratio ?? 0.5;
  const minImpressions = opts.minImpressions ?? 100;
  const out: Array<BelowCurvePage<T>> = [];
  for (const p of pages) {
    if (p.impressions < minImpressions) continue;
    const exp = expectedCtr(curve, p.position);
    if (exp === null || exp <= 0) continue;
    const r = p.ctr / exp;
    if (r >= ratio) continue;
    out.push({ page: p, expected: exp, ratio: r, lostClicks: Math.round((exp - p.ctr) * p.impressions) });
  }
  return out.sort((a, b) => b.lostClicks - a.lostClicks);
}
