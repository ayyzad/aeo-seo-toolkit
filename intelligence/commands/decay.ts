#!/usr/bin/env tsx
/**
 * Content Decay Tracker — articles in sustained decline, not 7-day noise
 *
 * No AI calls, no scraping — GSC only.
 *
 * `health` reports 7-day position movers, which is mostly noise at low volume:
 * a page swinging 4 → 21 → 6 across three weeks is not decaying, it is bouncing.
 * This splits a long lookback into equal consecutive buckets and only flags pages
 * whose decline is *monotonic enough* to be a trend rather than a bad week.
 *
 * A page is flagged when impressions (or position) worsen across a majority of
 * bucket-to-bucket transitions AND the first-to-last change clears a threshold.
 * Requiring both kills the two common false positives: a single catastrophic week
 * dragging an otherwise flat page, and a slow drift that never actually compounds.
 *
 * Newly published pages are excluded by default — a page with no impressions in
 * the earliest bucket is ramping, not decaying (--include-new to keep them).
 *
 * Buckets are contiguous, never share a day, and end at the last complete GSC
 * day (--lag trims more). Page rows are merged per canonical page before they
 * enter a bucket — the www/apex/#fragment variants GSC returns used to be pushed
 * as extra buckets, misaligning the series and printing growth as −99%.
 *
 * Usage:
 *   npm run decay                          # 6 buckets over 180d
 *   npm run decay -- --days 90 --buckets 3
 *   npm run decay -- --min-impressions 50  # ignore low-volume pages
 *   npm run decay -- --include-new         # measure ramped-then-fallen pages from their first non-zero bucket
 *   npm run decay -- --lag 3
 *   npm run decay -- --include-site-pages  # also /legal, /token … (blog posts only by default)
 *   npm run decay -- --json
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { querySearchAnalytics, type GscRow } from '../../shared/lib/gsc.js';
import { getSite } from '../../shared/sites/registry.js';
import { requireGscSiteUrl } from '../../shared/sites/analytics.js';
import { fmtDate, gscDataEnd, GSC_LAG_DAYS } from '../dates.js';
import { assembleBuckets, bucketRanges, detectDecay } from '../decay-lib.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';
export type { DecayingPage } from '../decay-lib.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    days: { type: 'string', default: '180' },
    buckets: { type: 'string', default: '6' },
    'min-impressions': { type: 'string', default: '30' },
    'min-drop': { type: 'string', default: '0.3' },
    limit: { type: 'string', default: '20' },
    'include-new': { type: 'boolean', default: false },
    lag: { type: 'string', default: String(GSC_LAG_DAYS) },
    'include-site-pages': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const days = parseInt(String(args.days ?? '180'), 10);
const bucketCount = parseInt(String(args.buckets ?? '6'), 10);
const minImpressions = parseInt(String(args['min-impressions'] ?? '30'), 10);
const minDrop = parseFloat(String(args['min-drop'] ?? '0.3'));
const limit = parseInt(String(args.limit ?? '20'), 10);
const includeNew = (args['include-new'] ?? false) as boolean;
const lag = parseInt(String(args.lag ?? GSC_LAG_DAYS), 10);
const includeSitePages = (args['include-site-pages'] ?? false) as boolean;
const asJson = (args.json ?? false) as boolean;

const SEVERITY_COLOR = { severe: chalk.red, moderate: chalk.yellow, mild: chalk.dim } as const;

/** Tiny inline sparkline so the trend shape is visible, not just the endpoints. */
function sparkline(values: number[]): string {
  const chars = '▁▂▃▄▅▆▇█';
  const max = Math.max(...values, 1);
  return values.map(v => chars[Math.min(chars.length - 1, Math.floor((v / max) * (chars.length - 1)))]).join('');
}

async function main() {
  const site = getSite(siteId);
  const gscSiteUrl = requireGscSiteUrl(site);

  const ranges = bucketRanges(days, bucketCount, gscDataEnd(lag));

  // One GSC call per bucket (page dimension) — cheap and well inside quota.
  const rowsPerBucket: GscRow[][] = [];
  for (const range of ranges) {
    rowsPerBucket.push(
      await querySearchAnalytics({
        siteUrl: gscSiteUrl,
        startDate: fmtDate(range.start),
        endDate: fmtDate(range.end),
        dimensions: ['page'],
        rowLimit: 5000,
      }),
    );
  }

  const pages = assembleBuckets(ranges, rowsPerBucket);
  // Refresh candidates are articles; /legal/terms losing impressions is not a content task.
  if (!includeSitePages) {
    for (const path of [...pages.keys()]) if (!path.startsWith('/blog/')) pages.delete(path);
  }
  const decaying = detectDecay(pages, { minImpressions, minDrop, includeNew });

  if (asJson) {
    console.log(JSON.stringify({
      site: siteId,
      days, buckets: bucketCount, minImpressions, minDrop, includeNew, lag,
      dataEnd: fmtDate(gscDataEnd(lag)),
      decaying,
    }, null, 2));
    return;
  }

  console.log(chalk.bold(`\n=== Content Decay — ${siteId} ===`));
  console.log(chalk.dim(
    `${bucketCount} buckets over ${days}d (${Math.floor(days / bucketCount)}d each) · ` +
    `${fmtDate(ranges[0].start)} → ${fmtDate(ranges[ranges.length - 1].end)}`,
  ));
  console.log(chalk.dim(
    `Flagged when: >=${(minDrop * 100).toFixed(0)}% impression loss AND a majority of buckets decline` +
    `${includeNew ? ' · ramped pages measured from their first non-zero bucket' : ' · newly-ramping pages excluded'}`,
  ));
  console.log(chalk.dim(`Variants (www/apex/#fragment) merged per page · data ends ${fmtDate(gscDataEnd(lag))} (lag ${lag}d)`));

  if (decaying.length === 0) {
    console.log(chalk.green(`\n  No page meets both decay criteria.`));
    console.log(chalk.dim(`  Loosen with --min-drop 0.2, or widen with --days 365.`));
    return;
  }

  for (const p of decaying.slice(0, limit)) {
    const sev = SEVERITY_COLOR[p.severity](p.severity.padEnd(8));
    const spark = sparkline(p.buckets.map(b => b.impressions));
    console.log(`\n  ${sev} ${chalk.bold(p.slug)}`);
    console.log(
      `      ${chalk.cyan(spark)}  ${p.firstImpressions} → ${p.lastImpressions} imp  ` +
      `${chalk.red(`-${(p.impressionDrop * 100).toFixed(0)}%`)}  ` +
      chalk.dim(`${(p.monotonicity * 100).toFixed(0)}% of steps declining`),
    );
    if (Math.abs(p.positionDrift) >= 1) {
      const dir = p.positionDrift > 0 ? chalk.red(`▼ ${p.positionDrift.toFixed(1)}`) : chalk.green(`▲ ${Math.abs(p.positionDrift).toFixed(1)}`);
      console.log(`      position drift: ${dir}   ${chalk.dim(`clicks lost: ${p.clicksLost}`)}`);
    }
  }
  if (decaying.length > limit) console.log(chalk.dim(`\n  … ${decaying.length - limit} more`));

  const severe = decaying.filter(p => p.severity === 'severe').length;
  console.log(chalk.bold(`\n\nSummary`));
  console.log(`  ${decaying.length} decaying page(s) · ${severe} severe`);
  console.log(chalk.dim(`  Refresh candidates: npm run optimize-content -- --slug <slug>`));
  console.log();
}

main().catch(err => {
  console.error(chalk.red(err instanceof Error ? err.message : String(err)));
  process.exit(1);
});
