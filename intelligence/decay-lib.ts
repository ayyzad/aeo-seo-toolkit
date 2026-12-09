/**
 * Pure pieces of the content-decay tracker: bucket ranges, series assembly
 * from raw GSC page rows, and the detector. Kept out of the command file so
 * they can be tested without talking to GSC.
 */

import { aggregatePageRows, type GscRow } from '../shared/lib/gsc.js';
import { fmtDate, gscDataEnd, shiftDays } from './dates.js';

export interface Bucket {
  start: string;
  end: string;
  impressions: number;
  clicks: number;
  position: number;
}

export interface DecayingPage {
  path: string;
  slug: string;
  buckets: Bucket[];
  /** Index of the bucket the drop is measured from (0 unless includeNew skipped leading zeros) */
  baselineIndex: number;
  totalImpressions: number;
  firstImpressions: number;
  lastImpressions: number;
  /** fraction lost from baseline bucket to last, 0..1 */
  impressionDrop: number;
  positionDrift: number;
  /** share of bucket-to-bucket transitions that got worse, 0..1 */
  monotonicity: number;
  clicksLost: number;
  severity: 'severe' | 'moderate' | 'mild';
}

/**
 * `count` consecutive buckets of `floor(days / count)` days each, ending at
 * `end` (default: last complete GSC day). Buckets are contiguous and never
 * share a day.
 */
export function bucketRanges(
  days: number,
  count: number,
  end: Date = gscDataEnd(),
): Array<{ start: Date; end: Date }> {
  const size = Math.max(1, Math.floor(days / count));
  const ranges: Array<{ start: Date; end: Date }> = [];
  for (let i = count - 1; i >= 0; i--) {
    const bucketEnd = shiftDays(end, -i * size);
    const bucketStart = shiftDays(bucketEnd, -(size - 1));
    ranges.push({ start: bucketStart, end: bucketEnd });
  }
  return ranges;
}

function zeroBucket(range: { start: Date; end: Date }): Bucket {
  return { start: fmtDate(range.start), end: fmtDate(range.end), impressions: 0, clicks: 0, position: 0 };
}

/**
 * Turn one raw row set per bucket into an aligned series per canonical path.
 * Rows are merged per page first (www/apex/fragment variants), so a page can
 * only ever contribute one bucket per range — the old loop pushed every
 * variant as its own bucket and misaligned the whole series.
 */
export function assembleBuckets(
  ranges: Array<{ start: Date; end: Date }>,
  rowsPerBucket: GscRow[][],
): Map<string, Bucket[]> {
  const pages = new Map<string, Bucket[]>();
  ranges.forEach((range, i) => {
    const merged = aggregatePageRows(rowsPerBucket[i] ?? [], { blogOnly: false });
    const seen = new Set<string>();
    for (const m of merged) {
      if (!pages.has(m.path)) {
        pages.set(m.path, ranges.slice(0, i).map(zeroBucket));
      }
      pages.get(m.path)!.push({
        start: fmtDate(range.start),
        end: fmtDate(range.end),
        impressions: m.impressions,
        clicks: m.clicks,
        position: m.position,
      });
      seen.add(m.path);
    }
    for (const [path, buckets] of pages) {
      if (!seen.has(path) && buckets.length === i) buckets.push(zeroBucket(range));
    }
  });
  return pages;
}

/**
 * Flag pages whose decline is consistent across buckets, not driven by one
 * bad week. With `includeNew`, the baseline is the first bucket that has any
 * impressions, so a page that ramped and then fell is measured from its ramp.
 */
export function detectDecay(
  pages: Map<string, Bucket[]>,
  opts: { minImpressions: number; minDrop: number; includeNew: boolean },
): DecayingPage[] {
  const decaying: DecayingPage[] = [];

  for (const [path, buckets] of pages) {
    const totalImpressions = buckets.reduce((s, b) => s + b.impressions, 0);
    if (totalImpressions < opts.minImpressions) continue;

    const baselineIndex = opts.includeNew ? buckets.findIndex((b) => b.impressions > 0) : 0;
    if (baselineIndex < 0 || baselineIndex >= buckets.length - 1) continue;
    const series = buckets.slice(baselineIndex);
    const first = series[0];
    const last = series[series.length - 1];
    // No early impressions means the page was ramping up, not decaying.
    if (first.impressions === 0) continue;

    const impressionDrop = (first.impressions - last.impressions) / first.impressions;
    if (impressionDrop < opts.minDrop) continue;

    let worseSteps = 0;
    for (let i = 1; i < series.length; i++) {
      if (series[i].impressions < series[i - 1].impressions) worseSteps++;
    }
    const monotonicity = worseSteps / (series.length - 1);
    if (monotonicity < 0.5) continue;

    const positionDrift =
      last.position > 0 && first.position > 0 ? last.position - first.position : 0;

    let severity: DecayingPage['severity'] = 'mild';
    if (impressionDrop >= 0.6 && monotonicity >= 0.75) severity = 'severe';
    else if (impressionDrop >= 0.4 || monotonicity >= 0.75) severity = 'moderate';

    decaying.push({
      path,
      slug: path.startsWith('/blog/') ? path.slice('/blog/'.length) : path,
      buckets,
      baselineIndex,
      totalImpressions,
      firstImpressions: first.impressions,
      lastImpressions: last.impressions,
      impressionDrop,
      positionDrift,
      monotonicity,
      clicksLost: Math.max(0, first.clicks - last.clicks),
      severity,
    });
  }

  return decaying.sort((a, b) => b.impressionDrop - a.impressionDrop);
}
