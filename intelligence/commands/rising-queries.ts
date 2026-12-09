#!/usr/bin/env tsx
/**
 * Rising Queries — GSC queries gaining impressions, filtered to real volume
 *
 * No AI calls, no scraping — GSC only. Complements `health`, whose "New Queries"
 * section only surfaces queries that had *zero* prior impressions (in practice
 * a tail of 2-impression noise). This command answers the other question: which
 * queries are actually growing, and which of those carry enough volume to act on.
 *
 * Compares two adjacent windows of equal length and reports queries where recent
 * impressions both grew and cleared a volume floor. Splits "climbing" (had prior
 * impressions) from "new" (none), because they warrant different responses:
 * climbing queries are usually a ranking/CTR play on existing content, new ones
 * are usually a content gap.
 *
 * Note: GSC lags ~2-3 days. The trailing edge of the recent window is often
 * incomplete, which biases this report toward under-reporting growth. Pass
 * `--lag 3` to end both windows before the incomplete days.
 *
 * Usage:
 *   npm run rising-queries                        # 28d vs prior 28d
 *   npm run rising-queries -- --days 7            # tighter window (noisy at low volume)
 *   npm run rising-queries -- --min-impressions 50
 *   npm run rising-queries -- --lag 3             # skip GSC's incomplete days
 *   npm run rising-queries -- --include-branded
 *   npm run rising-queries -- --json
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { querySearchAnalytics } from '../../shared/lib/gsc.js';
import { getSite } from '../../shared/sites/registry.js';
import { requireGscSiteUrl } from '../../shared/sites/analytics.js';
import { fmtDate, adjacentWindows, gscDataEnd } from '../dates.js';
import { classifyQueryShape } from '../query-shape.js';
import { classifyQueryIntent, type IntentBrand } from '../../shared/keyword-intel/intent.js';
import { siteIntentBrands } from '../../shared/keyword-intel/site-brands.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    days: { type: 'string', default: '28' },
    'min-impressions': { type: 'string', default: '20' },
    limit: { type: 'string', default: '25' },
    lag: { type: 'string', default: '2' },
    'include-branded': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const days = parseInt(String(args.days ?? '28'), 10);
const minImpressions = parseInt(String(args['min-impressions'] ?? '20'), 10);
const limit = parseInt(String(args.limit ?? '25'), 10);
const lag = Math.max(parseInt(String(args.lag ?? '2'), 10), 0);
const includeBranded = (args['include-branded'] ?? false) as boolean;
const asJson = (args.json ?? false) as boolean;



interface QueryMetrics {
  impressions: number;
  clicks: number;
  position: number;
}

export interface RisingQuery {
  query: string;
  shape: 'keyword' | 'question' | 'long-nl';
  impressions: number;
  priorImpressions: number;
  deltaImpressions: number;
  /** null when the query is new (no prior impressions to multiply from) */
  growthMultiple: number | null;
  isNew: boolean;
  clicks: number;
  position: number;
  priorPosition: number | null;
  /** positive = improved (moved toward #1) */
  positionDelta: number | null;
}

/** Pull one window as a query -> metrics map. */
async function fetchWindow(
  gscSiteUrl: string,
  startDate: Date,
  endDate: Date,
): Promise<Map<string, QueryMetrics>> {
  const rows = await querySearchAnalytics({
    siteUrl: gscSiteUrl,
    startDate: fmtDate(startDate),
    endDate: fmtDate(endDate),
    dimensions: ['query'],
    rowLimit: 5000,
  });

  const byQuery = new Map<string, QueryMetrics>();
  for (const row of rows) {
    const q = row.keys[0]?.toLowerCase();
    if (!q) continue;
    byQuery.set(q, {
      impressions: row.impressions,
      clicks: row.clicks,
      position: row.position,
    });
  }
  return byQuery;
}

/**
 * Queries whose impressions grew between the two windows and cleared the volume
 * floor. Exported so the studio / ontology can reuse the ranking without shelling out.
 */
export function computeRisingQueries(
  recent: Map<string, QueryMetrics>,
  prior: Map<string, QueryMetrics>,
  opts: { minImpressions: number; includeBranded: boolean; brandTerms?: string[] },
): RisingQuery[] {
  const rising: RisingQuery[] = [];
  const brandTerms = opts.brandTerms ?? [];

  for (const [query, cur] of recent) {
    if (cur.impressions < opts.minImpressions) continue;
    if (!opts.includeBranded && brandTerms.some(b => query.includes(b))) continue;

    const prev = prior.get(query);
    const priorImpressions = prev?.impressions ?? 0;
    const deltaImpressions = cur.impressions - priorImpressions;
    if (deltaImpressions <= 0) continue;

    rising.push({
      query,
      shape: classifyQueryShape(query),
      impressions: cur.impressions,
      priorImpressions,
      deltaImpressions,
      growthMultiple: priorImpressions > 0 ? cur.impressions / priorImpressions : null,
      isNew: priorImpressions === 0,
      clicks: cur.clicks,
      position: cur.position,
      priorPosition: prev?.position ?? null,
      // GSC position is "lower is better", so invert to make positive = improved
      positionDelta: prev ? prev.position - cur.position : null,
    });
  }

  return rising.sort((a, b) => b.deltaImpressions - a.deltaImpressions);
}

const shapeTag = (shape: RisingQuery['shape']) =>
  shape === 'keyword' ? 'kw' : shape === 'question' ? 'q?' : 'nl';

/** Brands for intent classification; filled in main() once the site is known. */
let intentBrands: IntentBrand[] = [];
const INTENT_TAG: Record<string, string> = {
  comparison: 'cmp',
  transactional: 'txn',
  informational: 'info',
  generic: 'gen',
  branded: 'brand',
  navigational: 'nav',
};
function intentTag(query: string): string {
  const res = classifyQueryIntent(query, intentBrands);
  if (res.unwinnable) return chalk.red('nav!'.padEnd(5));
  const tag = INTENT_TAG[res.intent] ?? res.intent;
  const c = res.intent === 'comparison' || res.intent === 'transactional' ? chalk.green : chalk.dim;
  return c(tag.padEnd(5));
}

function printRow(r: RisingQuery) {
  const imp = String(r.impressions).padStart(5);
  const delta = chalk.green(`+${r.deltaImpressions}`.padStart(6));
  const mult = r.growthMultiple === null ? chalk.dim('  new') : `${r.growthMultiple.toFixed(1)}x`.padStart(5);
  const clicks = r.clicks > 0 ? String(r.clicks).padStart(3) : chalk.dim('  0');

  let pos = `${r.position.toFixed(1)}`.padStart(5);
  if (r.positionDelta !== null && Math.abs(r.positionDelta) >= 1) {
    pos += r.positionDelta > 0
      ? chalk.green(` ▲${r.positionDelta.toFixed(1)}`.padEnd(6))
      : chalk.red(` ▼${Math.abs(r.positionDelta).toFixed(1)}`.padEnd(6));
  } else {
    pos += ' '.repeat(6);
  }

  console.log(
    `  ${imp} imp  ${delta}  ${mult}  ${clicks} clk  pos ${pos}  ${chalk.dim(shapeTag(r.shape))} ${intentTag(r.query)} ${r.query}`,
  );
}

async function main() {
  intentBrands = siteIntentBrands(siteId);
  const site = getSite(siteId);
  const gscSiteUrl = requireGscSiteUrl(site);

  const { recentStart, recentEnd, priorStart, priorEnd } = adjacentWindows(days, gscDataEnd(lag));

  const [recent, prior] = await Promise.all([
    fetchWindow(gscSiteUrl, recentStart, recentEnd),
    fetchWindow(gscSiteUrl, priorStart, priorEnd),
  ]);

  const rising = computeRisingQueries(recent, prior, {
    minImpressions,
    includeBranded,
    brandTerms: site.analytics.brandTerms,
  });

  if (asJson) {
    console.log(JSON.stringify({
      site: siteId,
      recentWindow: { start: fmtDate(recentStart), end: fmtDate(recentEnd) },
      priorWindow: { start: fmtDate(priorStart), end: fmtDate(priorEnd) },
      minImpressions,
      includeBranded,
      rising,
    }, null, 2));
    return;
  }

  console.log(chalk.bold(`\n=== Rising Queries — ${siteId} ===`));
  console.log(
    chalk.dim(`Recent: ${fmtDate(recentStart)} → ${fmtDate(recentEnd)}  vs  ` +
      `Prior: ${fmtDate(priorStart)} → ${fmtDate(priorEnd)}`),
  );
  console.log(
    chalk.dim(`Floor: >=${minImpressions} impressions in recent window` +
      `${includeBranded ? '' : ' · branded queries excluded'}`),
  );
  console.log(chalk.dim(`Windows end ${fmtDate(recentEnd)} (today−${lag}); equal length, no shared day.`));

  if (rising.length === 0) {
    console.log(chalk.dim(`\n  No rising queries above ${minImpressions} impressions.`));
    console.log(chalk.dim(`  Try --min-impressions 10, a longer --days, or --include-branded.`));
    return;
  }

  const climbing = rising.filter(r => !r.isNew);
  const fresh = rising.filter(r => r.isNew);

  if (climbing.length > 0) {
    console.log(chalk.cyan.bold(`\n1. Climbing — growing queries with existing history\n`));
    for (const r of climbing.slice(0, limit)) printRow(r);
    if (climbing.length > limit) {
      console.log(chalk.dim(`  … ${climbing.length - limit} more`));
    }
  }

  if (fresh.length > 0) {
    console.log(chalk.cyan.bold(`\n2. New — no impressions in the prior window\n`));
    for (const r of fresh.slice(0, limit)) printRow(r);
    if (fresh.length > limit) {
      console.log(chalk.dim(`  … ${fresh.length - limit} more`));
    }
  }

  // ── CTR opportunities: rising + visible + nobody clicking ──────────────
  const zeroClick = rising.filter(r => r.clicks === 0 && r.position <= 15);
  if (zeroClick.length > 0) {
    console.log(chalk.cyan.bold(`\n3. Rising but zero clicks (pos <= 15)\n`));
    console.log(chalk.dim('  Demand is growing and you rank — the snippet is losing the click.\n'));
    for (const r of zeroClick.slice(0, 10)) printRow(r);
  }

  const totalDelta = rising.reduce((sum, r) => sum + r.deltaImpressions, 0);
  console.log(chalk.bold(`\nSummary`));
  console.log(`  ${rising.length} rising queries · +${totalDelta} impressions`);
  console.log(`  ${climbing.length} climbing · ${fresh.length} new · ${zeroClick.length} with zero clicks`);
  const unwinnableRising = rising.filter((r) => classifyQueryIntent(r.query, intentBrands).unwinnable);
  if (unwinnableRising.length > 0) {
    console.log(chalk.dim(`  ${unwinnableRising.length} are competitor-navigational (nav!) — rising demand for someone else's app, not for us.`));
  }
  console.log();
}

main().catch(err => {
  console.error(chalk.red(err instanceof Error ? err.message : String(err)));
  process.exit(1);
});
