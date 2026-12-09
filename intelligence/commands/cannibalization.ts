#!/usr/bin/env tsx
/**
 * Cannibalization Audit — queries where more than one of our URLs competes
 *
 * No AI calls, no scraping — GSC only. In a hub-and-spoke content model this is
 * the characteristic failure mode: a hub and its spokes (or two sibling spokes)
 * both rank for the same query, Google splits authority between them, and each
 * lands lower than a single consolidated page would.
 *
 * Reports queries where 2+ URLs draw impressions, ranked by how much is at stake.
 * "Contested impressions" = impressions going to every URL except the primary one
 * — that is the volume being diluted, not the query's total.
 *
 * Severity is a judgment call, not a verdict. Two URLs on one query is normal when
 * intent genuinely differs (a hub and a deep-dive spoke can legitimately co-rank).
 * Treat `severe` as "look at this", not "merge these".
 *
 * Usage:
 *   npm run cannibalization                          # 28d window
 *   npm run cannibalization -- --days 90             # longer window, steadier
 *   npm run cannibalization -- --min-impressions 30
 *   npm run cannibalization -- --same-cluster-only   # only flag intra-cluster overlap
 *   npm run cannibalization -- --include-branded     # include navigational brand queries
 *   npm run cannibalization -- --json
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { querySearchAnalytics } from '../../shared/lib/gsc.js';
import { fmtDate, lookbackWindow } from '../dates.js';
import { loadClusters } from '../../shared/lib/cluster-registry.js';
import { getSite } from '../../shared/sites/registry.js';
import { requireGscSiteUrl } from '../../shared/sites/analytics.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    days: { type: 'string', default: '28' },
    'min-impressions': { type: 'string', default: '20' },
    'min-contested': { type: 'string', default: '5' },
    limit: { type: 'string', default: '25' },
    'same-cluster-only': { type: 'boolean', default: false },
    'include-branded': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const days = parseInt(String(args.days ?? '28'), 10);
const minImpressions = parseInt(String(args['min-impressions'] ?? '20'), 10);
const minContested = parseInt(String(args['min-contested'] ?? '5'), 10);
const limit = parseInt(String(args.limit ?? '25'), 10);
const sameClusterOnly = (args['same-cluster-only'] ?? false) as boolean;
const includeBranded = (args['include-branded'] ?? false) as boolean;
const asJson = (args.json ?? false) as boolean;

/**
 * Branded navigational queries are excluded by default. On "brewline" every
 * page on the site ranks at position ~1 — that is Google showing sitelinks for a
 * navigational query, not pages cannibalizing each other, and it drowns out the
 * real signal. Matches the brand-filter convention in health.ts.
 */


interface CompetingUrl {
  path: string;
  slug: string;
  impressions: number;
  clicks: number;
  position: number;
  clusterId: string | null;
  role: 'hub' | 'spoke' | null;
}

export interface CannibalizedQuery {
  query: string;
  totalImpressions: number;
  totalClicks: number;
  /** impressions going to every URL but the primary — the diluted volume */
  contestedImpressions: number;
  urls: CompetingUrl[];
  /** gap between best and worst competing position; small gap = closer fight */
  positionSpread: number;
  sameCluster: boolean;
  /** a hub and one of its own spokes are competing */
  hubVsSpoke: boolean;
  severity: 'severe' | 'moderate' | 'mild';
}

/**
 * Normalize a GSC page URL to a comparable path. Strips the origin, any query
 * string, and — importantly — the fragment: Google reports scroll-to-text anchors
 * (`#62180a2c3e9d`) as separate rows for the *same* page, which would otherwise
 * read as a page cannibalizing itself.
 */
const pathOf = (url: string) =>
  url
    .replace(/^https?:\/\/[^/]+/, '')
    .replace(/[?#].*$/, '')
    .replace(/\/$/, '') || '/';
const slugOf = (path: string) => path.split('/blog/').pop()?.replace(/\/$/, '') ?? path;

/** slug -> {clusterId, role} from the local cluster registry */
function buildSlugIndex(siteId: string): Map<string, { clusterId: string; role: 'hub' | 'spoke' }> {
  const index = new Map<string, { clusterId: string; role: 'hub' | 'spoke' }>();
  for (const cluster of loadClusters(siteId)) {
    if (cluster.hubSlug) index.set(cluster.hubSlug, { clusterId: cluster.id, role: 'hub' });
    for (const spoke of cluster.spokes ?? []) {
      index.set(spoke.slug, { clusterId: cluster.id, role: 'spoke' });
    }
  }
  return index;
}

/**
 * Group query+page rows into per-query competition sets.
 * Exported so the studio / ontology can reuse the detection without shelling out.
 */
export function detectCannibalization(
  rows: Array<{ query: string; page: string; impressions: number; clicks: number; position: number }>,
  slugIndex: Map<string, { clusterId: string; role: 'hub' | 'spoke' }>,
  opts: { minImpressions: number; minContested: number; sameClusterOnly: boolean; includeBranded: boolean; brandTerms?: string[] },
): CannibalizedQuery[] {
  // Merge by normalized path first — GSC can return the same page more than once
  // per query (trailing slash, protocol, tracking params), which would otherwise
  // look like a page cannibalizing itself.
  const byQuery = new Map<string, Map<string, CompetingUrl>>();

  for (const row of rows) {
    if (!opts.includeBranded && (opts.brandTerms ?? []).some(b => row.query.includes(b))) continue;

    const path = pathOf(row.page);
    const slug = slugOf(path);
    const meta = slugIndex.get(slug) ?? null;

    if (!byQuery.has(row.query)) byQuery.set(row.query, new Map());
    const pages = byQuery.get(row.query)!;
    const existing = pages.get(path);

    if (existing) {
      // Impression-weighted mean keeps the merged position honest.
      const totalImp = existing.impressions + row.impressions;
      existing.position = totalImp > 0
        ? (existing.position * existing.impressions + row.position * row.impressions) / totalImp
        : existing.position;
      existing.impressions = totalImp;
      existing.clicks += row.clicks;
    } else {
      pages.set(path, {
        path,
        slug,
        impressions: row.impressions,
        clicks: row.clicks,
        position: row.position,
        clusterId: meta?.clusterId ?? null,
        role: meta?.role ?? null,
      });
    }
  }

  const found: CannibalizedQuery[] = [];

  for (const [query, pages] of byQuery) {
    const urls = [...pages.values()];
    if (urls.length < 2) continue;

    const totalImpressions = urls.reduce((s, u) => s + u.impressions, 0);
    if (totalImpressions < opts.minImpressions) continue;

    // Primary = the URL Google favours most; everything else is the diluted share.
    urls.sort((a, b) => b.impressions - a.impressions);
    const contestedImpressions = totalImpressions - urls[0].impressions;
    if (contestedImpressions < opts.minContested) continue;

    const clusterIds = urls.map(u => u.clusterId).filter(Boolean);
    const sameCluster = clusterIds.length >= 2 && new Set(clusterIds).size === 1;
    if (opts.sameClusterOnly && !sameCluster) continue;

    const hubVsSpoke =
      sameCluster &&
      urls.some(u => u.role === 'hub') &&
      urls.some(u => u.role === 'spoke');

    const positions = urls.map(u => u.position);
    const positionSpread = Math.max(...positions) - Math.min(...positions);

    // Close positions + meaningful contested volume = the URLs are genuinely
    // trading places. A wide spread usually means one page is simply irrelevant.
    let severity: CannibalizedQuery['severity'] = 'mild';
    if (contestedImpressions >= 25 && positionSpread <= 10) severity = 'severe';
    else if (contestedImpressions >= 10 || positionSpread <= 5) severity = 'moderate';

    found.push({
      query,
      totalImpressions,
      totalClicks: urls.reduce((s, u) => s + u.clicks, 0),
      contestedImpressions,
      urls,
      positionSpread,
      sameCluster,
      hubVsSpoke,
      severity,
    });
  }

  return found.sort((a, b) => b.contestedImpressions - a.contestedImpressions);
}

const SEVERITY_COLOR = {
  severe: chalk.red,
  moderate: chalk.yellow,
  mild: chalk.dim,
} as const;

function printQuery(c: CannibalizedQuery) {
  const tags: string[] = [];
  if (c.hubVsSpoke) tags.push(chalk.magenta('hub-vs-spoke'));
  else if (c.sameCluster) tags.push(chalk.blue('same-cluster'));
  if (c.totalClicks === 0) tags.push(chalk.dim('0 clicks'));

  const sev = SEVERITY_COLOR[c.severity](c.severity.padEnd(8));
  console.log(
    `\n  ${sev} ${chalk.bold(c.query)}  ${chalk.dim(`${c.totalImpressions} imp total · ${c.contestedImpressions} contested`)}` +
      (tags.length ? `  ${tags.join(' ')}` : ''),
  );
  for (const [i, u] of c.urls.entries()) {
    const marker = i === 0 ? chalk.green('primary') : chalk.dim('competing');
    const role = u.role ? chalk.dim(`[${u.role}]`) : '';
    console.log(
      `      ${String(u.impressions).padStart(4)} imp  ${String(u.clicks).padStart(2)} clk  ` +
        `pos ${u.position.toFixed(1).padStart(5)}  ${marker.padEnd(18)} ${u.path} ${role}`,
    );
  }
}

async function main() {
  const site = getSite(siteId);
  const gscSiteUrl = requireGscSiteUrl(site);

  const { startDate, endDate } = lookbackWindow(days);

  const rawRows = await querySearchAnalytics({
    siteUrl: gscSiteUrl,
    startDate: fmtDate(startDate),
    endDate: fmtDate(endDate),
    dimensions: ['query', 'page'],
    rowLimit: 5000,
  });

  const rows = rawRows.map(r => ({
    query: r.keys[0].toLowerCase(),
    page: r.keys[1],
    impressions: r.impressions,
    clicks: r.clicks,
    position: r.position,
  }));

  const slugIndex = buildSlugIndex(siteId);
  const found = detectCannibalization(rows, slugIndex, {
    minImpressions,
    minContested,
    sameClusterOnly,
    includeBranded,
    brandTerms: site.analytics.brandTerms,
  });

  if (asJson) {
    console.log(JSON.stringify({
      site: siteId,
      window: { start: fmtDate(startDate), end: fmtDate(endDate) },
      minImpressions,
      minContested,
      sameClusterOnly,
      cannibalized: found,
    }, null, 2));
    return;
  }

  console.log(chalk.bold(`\n=== Cannibalization Audit — ${siteId} ===`));
  console.log(chalk.dim(`Window: ${fmtDate(startDate)} → ${fmtDate(endDate)} (${days}d)`));
  console.log(chalk.dim(
    `Floor: >=${minImpressions} total imp · >=${minContested} contested imp` +
    `${sameClusterOnly ? ' · same-cluster only' : ''}` +
    `${includeBranded ? '' : ' · branded queries excluded'}`,
  ));

  if (found.length === 0) {
    console.log(chalk.green(`\n  No cannibalization above the floor. `) + chalk.dim('Try --min-contested 1 or a longer --days.'));
    return;
  }

  const severe = found.filter(c => c.severity === 'severe');
  const moderate = found.filter(c => c.severity === 'moderate');
  const hubSpoke = found.filter(c => c.hubVsSpoke);

  for (const c of found.slice(0, limit)) printQuery(c);
  if (found.length > limit) console.log(chalk.dim(`\n  … ${found.length - limit} more`));

  const totalContested = found.reduce((s, c) => s + c.contestedImpressions, 0);

  console.log(chalk.bold(`\n\nSummary`));
  console.log(`  ${found.length} cannibalized queries · ${totalContested} contested impressions`);
  console.log(`  ${severe.length} severe · ${moderate.length} moderate · ${found.length - severe.length - moderate.length} mild`);
  if (hubSpoke.length > 0) {
    console.log(chalk.magenta(`  ${hubSpoke.length} hub-vs-spoke — a pillar competing with its own spoke`));
  }
  console.log(chalk.dim(`\n  Fixes: consolidate near-duplicates, or differentiate intent and point`));
  console.log(chalk.dim(`  the weaker page's internal links at the stronger one (npm run link-patch).`));
  console.log();
}

main().catch(err => {
  console.error(chalk.red(err instanceof Error ? err.message : String(err)));
  process.exit(1);
});
