#!/usr/bin/env tsx
/**
 * Meta Optimization Checker
 *
 * Compares GSC metrics before vs after each logged optimization using
 * equal-length daily windows (not mismatched lookbacks).
 *
 * Usage:
 *   npm run check-meta
 *   npm run check-meta -- --days 28          # window length each side (default 28)
 *   npm run check-meta -- --slug <slug>      # one page
 *   npm run check-meta -- --min-days 14      # skip entries younger than this (default 14)
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDailyPageMetrics, type DailyMetric, querySearchAnalytics } from '../../shared/lib/gsc.js';
import { getSite } from '../../shared/sites/registry.js';
import { requireGscSiteUrl } from '../../shared/sites/analytics.js';
import { daysSince } from '../dates.js';
import { equalWindows, sumWindow, MIN_BASELINE_IMPRESSIONS } from '../windows.js';
import type { MetaOptimizationEntry } from '../optimize/meta-shared.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    days: { type: 'string', default: '28' },
    slug: { type: 'string' },
    'min-days': { type: 'string', default: '14' },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const windowDays = parseInt(String(args.days ?? '28'), 10);
const minDays = parseInt(String(args['min-days'] ?? '14'), 10);
const targetSlug = args.slug as string | undefined;

function loadLog(): MetaOptimizationEntry[] {
  const p = join('sites', siteId, 'meta-optimization-log.json');
  if (!existsSync(p)) {
    console.error(chalk.red(`No optimization log found at ${p}. Run optimize-meta first.`));
    process.exit(1);
  }
  return JSON.parse(readFileSync(p, 'utf-8'));
}

/** Property-wide daily totals, cached per span (one GSC call per distinct window). */
const siteDailyCache = new Map<string, DailyMetric[]>();
async function getSiteDaily(siteUrl: string, startDate: string, endDate: string): Promise<DailyMetric[]> {
  const key = `${startDate}..${endDate}`;
  const hit = siteDailyCache.get(key);
  if (hit) return hit;
  const rows = await querySearchAnalytics({
    siteUrl,
    startDate,
    endDate,
    dimensions: ['date'],
    rowLimit: 500,
  });
  const daily: DailyMetric[] = rows.map((r) => ({
    date: r.keys[0],
    clicks: r.clicks,
    impressions: r.impressions,
    ctr: r.ctr,
    position: r.position,
  }));
  siteDailyCache.set(key, daily);
  return daily;
}

async function main() {
  let log = loadLog();
  if (targetSlug) log = log.filter((e) => e.slug === targetSlug);

  const site = getSite(siteId);
  const gscSiteUrl = requireGscSiteUrl(site);

  if (log.length === 0) {
    console.log(chalk.yellow('No optimizations logged for this filter.'));
    return;
  }

  console.log(chalk.bold(`\nMeta Optimization Report — ${siteId}`));
  console.log(
    chalk.dim(
      `Equal windows: ${windowDays}d before vs after opt date · min age ${minDays}d for verdict\n`,
    ),
  );

  let improved = 0;
  let declined = 0;
  let flat = 0;
  let pending = 0;

  for (const entry of log) {
    // Prefer publishedAt (set via --mark-published) over draft write date
    const clockStart = (entry as MetaOptimizationEntry & { publishedAt?: string }).publishedAt || entry.date;
    const age = daysSince(clockStart);
    const label = entry.newTitle || entry.title;

    console.log(chalk.bold(label));
    console.log(chalk.dim(`  Slug: ${entry.slug}`));
    console.log(
      chalk.dim(
        `  Clock: ${clockStart} (${age}d ago)` +
          (entry.appliedAs ? ` · appliedAs=${entry.appliedAs}` : '') +
          ((entry as { publishedAt?: string }).publishedAt
            ? ` · publishedAt=${(entry as { publishedAt?: string }).publishedAt}`
            : ''),
      ),
    );

    if (entry.appliedAs === 'draft' && !(entry as { publishedAt?: string }).publishedAt) {
      console.log(
        chalk.yellow(
          '  → PENDING: still a draft — take it live (title/excerpt only, draft discarded, clock started):\n' +
            `     npm run optimize-meta -- --publish-logged --slug ${entry.slug}\n` +
            `     (or publish in Studio, then: npm run optimize-meta -- --mark-published --slug ${entry.slug})\n`,
        ),
      );
      pending++;
      continue;
    }

    if (age < minDays) {
      console.log(
        chalk.yellow(
          `  → PENDING: only ${age}d since publish/opt (need ≥${minDays}d for a fair read)\n`,
        ),
      );
      pending++;
      continue;
    }

    const pageUrl = `https://${getSite(siteId).domain}/blog/${entry.slug}`;
    // Pre: [clockStart − windowDays, clockStart − 1]; post: [clockStart, +windowDays − 1]
    // capped at the last complete GSC day (today − 2), pre shortened to match.
    const { preEnd, preStartAligned, postStart, postEnd, postLen, alignedDays } = equalWindows(
      clockStart,
      windowDays,
    );

    if (postLen < minDays) {
      console.log(
        chalk.yellow(
          `  → PENDING: only ${postLen}d of post-change GSC data (need ≥${minDays}d)\n`,
        ),
      );
      pending++;
      continue;
    }

    let daily: DailyMetric[];
    try {
      daily = await getDailyPageMetrics(gscSiteUrl, pageUrl, preStartAligned, postEnd);
    } catch (err: any) {
      console.log(chalk.red(`  GSC daily fetch failed: ${err.message}\n`));
      continue;
    }

    const before = sumWindow(daily, preStartAligned, preEnd);
    const after = sumWindow(daily, postStart, postEnd);

    // Control: the whole property over the same two windows. A page CTR that
    // moves with the site is seasonality or a SERP change, not the new title.
    let siteBefore: ReturnType<typeof sumWindow> | null = null;
    let siteAfter: ReturnType<typeof sumWindow> | null = null;
    try {
      const siteDaily = await getSiteDaily(gscSiteUrl, preStartAligned, postEnd);
      siteBefore = sumWindow(siteDaily, preStartAligned, preEnd);
      siteAfter = sumWindow(siteDaily, postStart, postEnd);
    } catch {
      /* control is optional */
    }

    const ctrBefore = before.ctr * 100;
    const ctrAfter = after.ctr * 100;
    const ctrDelta = ctrAfter - ctrBefore;
    const clickDelta = after.clicks - before.clicks;
    const impDelta = after.impressions - before.impressions;
    const posDelta = after.position - before.position;

    console.log(
      chalk.dim(
        `  Windows: pre ${preStartAligned}→${preEnd} · post ${postStart}→${postEnd} (${alignedDays}d each)`,
      ),
    );
    console.log(`  ${''.padEnd(16)} ${'Before'.padStart(10)} ${'After'.padStart(10)} ${'Delta'.padStart(10)}`);
    console.log(
      `  ${'Impressions'.padEnd(16)} ${String(before.impressions).padStart(10)} ${String(after.impressions).padStart(10)} ${(impDelta >= 0 ? '+' : '') + impDelta}`,
    );
    console.log(
      `  ${'Clicks'.padEnd(16)} ${String(before.clicks).padStart(10)} ${String(after.clicks).padStart(10)} ${(clickDelta >= 0 ? '+' : '') + clickDelta}`,
    );
    const ctrColor = ctrDelta > 0.3 ? chalk.green : ctrDelta < -0.3 ? chalk.red : chalk.yellow;
    const posColor = posDelta < -0.3 ? chalk.green : posDelta > 0.3 ? chalk.red : chalk.yellow;
    console.log(
      ctrColor(
        `  ${'CTR'.padEnd(16)} ${ctrBefore.toFixed(2).padStart(9)}% ${ctrAfter.toFixed(2).padStart(9)}% ${(ctrDelta >= 0 ? '+' : '') + ctrDelta.toFixed(2)}%`,
      ),
    );
    console.log(
      posColor(
        `  ${'Position'.padEnd(16)} ${before.position.toFixed(1).padStart(10)} ${after.position.toFixed(1).padStart(10)} ${(posDelta >= 0 ? '+' : '') + posDelta.toFixed(1)}`,
      ),
    );

    // Difference-in-differences: page CTR change minus site CTR change.
    let netCtrDelta = ctrDelta;
    let siteMovedSameWay = false;
    if (siteBefore && siteAfter && siteBefore.impressions > 0 && siteAfter.impressions > 0) {
      const siteCtrDelta = (siteAfter.ctr - siteBefore.ctr) * 100;
      netCtrDelta = ctrDelta - siteCtrDelta;
      siteMovedSameWay = Math.sign(siteCtrDelta) === Math.sign(ctrDelta) && Math.abs(siteCtrDelta) >= 0.5 * Math.abs(ctrDelta) && Math.abs(ctrDelta) > 0.3;
      console.log(
        chalk.dim(
          `  ${'Site CTR (ctl)'.padEnd(16)} ${(siteBefore.ctr * 100).toFixed(2).padStart(9)}% ${(siteAfter.ctr * 100).toFixed(2).padStart(9)}% ${(siteCtrDelta >= 0 ? '+' : '') + siteCtrDelta.toFixed(2)}%   → net page effect ${(netCtrDelta >= 0 ? '+' : '') + netCtrDelta.toFixed(2)} pp`,
        ),
      );
      if (siteMovedSameWay) {
        console.log(chalk.yellow('  The whole site moved the same way — most of this delta is not the new title.'));
      }
    }

    // Also show snapshot-at-opt for context (long-window baseline)
    if (entry.gscAtOptimization) {
      const b = entry.gscAtOptimization;
      console.log(
        chalk.dim(
          `  Log baseline (at write): ${b.impressions} imp · ${b.clicks} clicks · ${(b.ctr * 100).toFixed(2)}% CTR · pos ${b.position.toFixed(1)}`,
        ),
      );
    }

    if (after.impressions < 50 && before.impressions < 50) {
      console.log(chalk.yellow('  → FLAT (too few impressions in window for a firm call)'));
      flat++;
    } else if (before.impressions < MIN_BASELINE_IMPRESSIONS) {
      // A page that barely existed before the change has no baseline to beat.
      console.log(chalk.yellow(`  → INCONCLUSIVE (only ${before.impressions} impressions before the change — no baseline)`));
      flat++;
    } else if (netCtrDelta > 0.3 || (clickDelta > 0 && netCtrDelta >= 0)) {
      console.log(chalk.green(`  → IMPROVED${siteMovedSameWay ? chalk.yellow(' (site-adjusted; lift is smaller than it looks)') : ''}`));
      improved++;
    } else if (netCtrDelta < -0.3) {
      console.log(chalk.red(`  → DECLINED${siteMovedSameWay ? chalk.yellow(' (site fell too — partly seasonal)') : ''}`));
      declined++;
    } else {
      console.log(chalk.yellow('  → FLAT'));
      flat++;
    }
    console.log('');
  }

  console.log(chalk.bold('--- Summary ---'));
  console.log(chalk.green(`  Improved: ${improved}`));
  console.log(chalk.red(`  Declined: ${declined}`));
  console.log(chalk.yellow(`  Flat: ${flat}`));
  console.log(chalk.cyan(`  Pending: ${pending}`));
  console.log(chalk.dim(`\n  Entries checked: ${log.length}`));
  console.log(
    chalk.dim(
      '  Note: windows end at the last complete GSC day (today−2). Prefer ≥14–28 days post-publish before trusting CTR deltas.\n',
    ),
  );
}

main().catch((err) => {
  console.error(chalk.red(err.message));
  process.exit(1);
});
