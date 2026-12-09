#!/usr/bin/env tsx
/**
 * Content Optimization Checker
 *
 * Compares each enhanced article's GSC metrics in equal-length windows before
 * and after its optimization date (the same method as check-meta). The old
 * version compared one shared lookback — from the earliest optimization to
 * today — against a 90-day snapshot, so every delta mixed periods.
 *
 * Usage:
 *   npm run check-content
 *   npm run check-content -- --days 28        # window length each side (default 28)
 *   npm run check-content -- --slug <slug>
 *   npm run check-content -- --min-days 14    # skip entries younger than this (default 14)
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDailyPageMetrics, type DailyMetric } from '../../shared/lib/gsc.js';
import { getSite } from '../../shared/sites/registry.js';
import { requireGscSiteUrl } from '../../shared/sites/analytics.js';
import { daysSince } from '../dates.js';
import { equalWindows, sumWindow, MIN_BASELINE_IMPRESSIONS } from '../windows.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';

interface ContentOptLogEntry {
  slug: string;
  title: string;
  date: string;
  signal: string;
  sectionsAdded: number;
  sectionsStrengthened: number;
  outdatedUpdated: number;
  excerptChanged: boolean;
  sanityDraftId: string;
  gscAtOptimization: {
    impressions: number;
    clicks: number;
    ctr: number;
    position: number;
    impressionSlope: number;
    positionSlope: number;
  };
}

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

function loadLog(): ContentOptLogEntry[] {
  const p = join('sites', siteId, 'content-optimization-log.json');
  if (!existsSync(p)) {
    console.error(chalk.red(`No content optimization log found at ${p}. Run optimize-content first.`));
    process.exit(1);
  }
  return JSON.parse(readFileSync(p, 'utf-8'));
}

async function main() {
  let log = loadLog();
  if (targetSlug) log = log.filter((e) => e.slug === targetSlug);
  const site = getSite(siteId);
  const gscSiteUrl = requireGscSiteUrl(site);

  if (log.length === 0) {
    console.log(chalk.yellow('No content optimizations logged for this filter.'));
    return;
  }

  console.log(chalk.bold(`\nContent Optimization Report — ${siteId}`));
  console.log(
    chalk.dim(`Equal windows: ${windowDays}d before vs after each optimization date · min age ${minDays}d for verdict\n`),
  );

  let improved = 0;
  let declined = 0;
  let flat = 0;
  let pending = 0;
  let inconclusive = 0;

  for (const entry of log) {
    const daysSinceOpt = daysSince(entry.date);

    console.log(chalk.bold(`${entry.title}`));
    console.log(chalk.dim(`  Optimized: ${entry.date} (${daysSinceOpt} days ago) | Signal: ${entry.signal}`));
    console.log(chalk.dim(`  Changes: +${entry.sectionsAdded} sections, ~${entry.sectionsStrengthened} strengthened, ~${entry.outdatedUpdated} updated${entry.excerptChanged ? ', excerpt rewritten' : ''}`));

    const w = equalWindows(entry.date, windowDays);
    if (w.postLen < minDays) {
      console.log(chalk.yellow(`  → PENDING: only ${w.postLen}d of post-change GSC data (need ≥${minDays}d)\n`));
      pending++;
      continue;
    }

    const pageUrl = `https://${site.domain}/blog/${entry.slug}`;
    let daily: DailyMetric[];
    try {
      daily = await getDailyPageMetrics(gscSiteUrl, pageUrl, w.preStartAligned, w.postEnd);
    } catch (err: any) {
      console.log(chalk.red(`  GSC daily fetch failed: ${err.message}\n`));
      continue;
    }

    const before = sumWindow(daily, w.preStartAligned, w.preEnd);
    const after = sumWindow(daily, w.postStart, w.postEnd);

    const ctrBefore = before.ctr * 100;
    const ctrNow = after.ctr * 100;
    const ctrDelta = ctrNow - ctrBefore;
    const impDelta = after.impressions - before.impressions;
    const clickDelta = after.clicks - before.clicks;
    const posDelta = after.position - before.position;

    const ctrColor = ctrDelta > 0.5 ? chalk.green : ctrDelta < -0.5 ? chalk.red : chalk.yellow;
    const posColor = posDelta < -0.5 ? chalk.green : posDelta > 0.5 ? chalk.red : chalk.yellow;

    console.log(chalk.dim(`  Windows: pre ${w.preStartAligned}→${w.preEnd} · post ${w.postStart}→${w.postEnd} (${w.alignedDays}d each)`));
    console.log(`  ${''.padEnd(16)} ${'Before'.padStart(10)} ${'After'.padStart(10)} ${'Delta'.padStart(10)}`);
    console.log(`  ${'Impressions'.padEnd(16)} ${String(before.impressions).padStart(10)} ${String(after.impressions).padStart(10)} ${(impDelta >= 0 ? '+' : '') + impDelta}`);
    console.log(`  ${'Clicks'.padEnd(16)} ${String(before.clicks).padStart(10)} ${String(after.clicks).padStart(10)} ${(clickDelta >= 0 ? '+' : '') + clickDelta}`);
    console.log(ctrColor(`  ${'CTR'.padEnd(16)} ${ctrBefore.toFixed(1).padStart(9)}% ${ctrNow.toFixed(1).padStart(9)}% ${(ctrDelta >= 0 ? '+' : '') + ctrDelta.toFixed(1)}%`));
    console.log(posColor(`  ${'Position'.padEnd(16)} ${before.position.toFixed(1).padStart(10)} ${after.position.toFixed(1).padStart(10)} ${(posDelta >= 0 ? '+' : '') + posDelta.toFixed(1)}`));
    const b = entry.gscAtOptimization;
    console.log(chalk.dim(`  Log baseline (90d at write): ${b.impressions} imp · ${b.clicks} clicks · ${(b.ctr * 100).toFixed(1)}% CTR · pos ${b.position.toFixed(1)} · slopes imp ${b.impressionSlope >= 0 ? '+' : ''}${b.impressionSlope.toFixed(3)}/day, pos ${b.positionSlope >= 0 ? '+' : ''}${b.positionSlope.toFixed(3)}/day`));

    if (before.impressions < MIN_BASELINE_IMPRESSIONS && after.impressions < MIN_BASELINE_IMPRESSIONS) {
      console.log(chalk.yellow('  → INCONCLUSIVE (too few impressions on both sides)'));
      inconclusive++;
      console.log('');
      continue;
    }
    if (before.impressions < MIN_BASELINE_IMPRESSIONS) {
      console.log(chalk.yellow(`  → INCONCLUSIVE (only ${before.impressions} impressions before the change — no baseline)`));
      inconclusive++;
      console.log('');
      continue;
    }

    // Success = position improving OR CTR improving (either drives more traffic)
    const posImproved = posDelta < -0.5;
    const ctrImproved = ctrDelta > 0.5;
    const posDeclined = posDelta > 0.5;
    const ctrDeclined = ctrDelta < -0.5;

    if (posImproved && ctrImproved) {
      console.log(chalk.green('  → IMPROVED (position + CTR both up)'));
      improved++;
    } else if (posImproved) {
      console.log(chalk.green('  → IMPROVED (position gained)'));
      improved++;
    } else if (ctrImproved) {
      console.log(chalk.green('  → IMPROVED (CTR up)'));
      improved++;
    } else if (posDeclined && ctrDeclined) {
      console.log(chalk.red('  → DECLINED (position + CTR both down)'));
      declined++;
    } else if (posDeclined) {
      console.log(chalk.red('  → DECLINED (position lost)'));
      declined++;
    } else if (ctrDeclined) {
      console.log(chalk.red('  → DECLINED (CTR down)'));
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
  console.log(chalk.yellow(`  Inconclusive: ${inconclusive}`));
  console.log(chalk.cyan(`  Pending: ${pending}`));
  console.log(chalk.dim(`\n  Entries checked: ${log.length}`));
  console.log(chalk.dim('  Note: windows end at the last complete GSC day (today−2); prefer ≥28 days post-change before trusting deltas.\n'));
}

main().catch((err) => {
  console.error(chalk.red(err.message));
  process.exit(1);
});
