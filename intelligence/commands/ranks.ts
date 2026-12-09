#!/usr/bin/env tsx
/**
 * Rank tracking for *intended* keywords — cluster targetKeyword, spoke anchors,
 * queued/recent questions. GSC only sees queries that already have impressions;
 * this checks live SERPs for the terms we actually meant to rank for.
 *
 * COSTS DataForSEO SERP credits (~$0.0006/keyword at depth 10). --limit and
 * --max-cost bound spend. Cached 24h unless --force.
 *
 * Usage:
 *   npm run ranks
 *   npm run ranks -- --cluster espresso-machines-guides
 *   npm run ranks -- --limit 20 --depth 10
 *   npm run ranks -- --dry-run
 *   npm run ranks -- --json
 */

import chalk from 'chalk';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  getOrganicSerp,
  isDataForSeoConfigured,
  probeDataForSeo,
} from '../../shared/lib/dataforseo.js';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { collectRankSeeds, rankDelta, rowFromSerp, type RankRow, type RankSnapshot } from '../ranks-lib.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    cluster: { type: 'string' },
    limit: { type: 'string', default: '40' },
    depth: { type: 'string', default: '10' },
    'max-cost': { type: 'string', default: '1' },
    force: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const clusterFilter = args.cluster as string | undefined;
const limit = parseInt(String(args.limit ?? '40'), 10);
const depth = parseInt(String(args.depth ?? '10'), 10);
const maxCost = parseFloat(String(args['max-cost'] ?? '1'));
const force = Boolean(args.force);
const dryRun = Boolean(args['dry-run']);
const asJson = Boolean(args.json);

function snapshotDir(): string {
  return resolve(getSiteDir(siteId), 'rank-snapshots');
}

function loadPrevious(): RankSnapshot | null {
  const p = join(snapshotDir(), 'latest.json');
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf-8')) as RankSnapshot;
  } catch {
    return null;
  }
}

async function main() {
  const site = getSite(siteId);
  console.log(chalk.bold(`\n=== Rank tracking — ${site.displayName} ===\n`));

  const seeds = collectRankSeeds(siteId, clusterFilter).slice(0, limit);
  console.log(chalk.dim(`  ${seeds.length} keywords (limit ${limit})${clusterFilter ? ` · cluster ${clusterFilter}` : ''}`));
  console.log(chalk.dim(`  depth ${depth} · max-cost $${maxCost}${force ? ' · force' : ''}\n`));

  if (dryRun) {
    for (const s of seeds) {
      console.log(`  ${s.source.padEnd(8)} ${(s.clusterId ?? '—').padEnd(32)} ${s.keyword}`);
    }
    console.log(chalk.dim('\n  (dry-run — no SERP spend)\n'));
    return;
  }

  if (!isDataForSeoConfigured()) {
    console.error(chalk.red('DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD not set\n'));
    process.exit(1);
  }

  try {
    const probe = await probeDataForSeo();
    console.log(
      chalk.dim(
        `  Account: ${probe.login || 'ok'}` +
          (probe.money != null ? ` · balance ~$${probe.money.toFixed(2)}` : ''),
      ),
    );
  } catch (err: any) {
    console.error(chalk.red(`Auth failed: ${err.message}\n`));
    process.exit(1);
  }

  const previous = loadPrevious();
  const prevByKw = new Map((previous?.rows ?? []).map((r) => [r.keyword.toLowerCase(), r]));
  let spent = 0;
  const rows: RankRow[] = [];

  for (const seed of seeds) {
    if (spent >= maxCost) {
      console.log(chalk.yellow(`  Spend cap reached ($${spent.toFixed(4)} ≥ --max-cost ${maxCost}); remaining keywords skipped`));
      break;
    }
    let hit = false;
    try {
      const serp = await getOrganicSerp(seed.keyword, {
        depth,
        force,
        cacheTtlHours: 24,
        onCacheHit: () => {
          hit = true;
        },
      });
      if (!hit) spent += serp.cost;
      rows.push(rowFromSerp(seed, serp.items, site.domain, depth, hit ? 0 : serp.cost));
    } catch (err: any) {
      console.log(chalk.red(`  ${seed.keyword}: ${String(err?.message).slice(0, 120)}`));
    }
  }

  rows.sort((a, b) => {
    if (a.ourRank == null && b.ourRank == null) return 0;
    if (a.ourRank == null) return 1;
    if (b.ourRank == null) return -1;
    return a.ourRank - b.ourRank;
  });

  if (asJson) {
    console.log(JSON.stringify({ spent, rows }, null, 2));
  } else {
    console.log(
      `\n  ${'rank'.padStart(5)}  ${'Δ'.padStart(4)}  ${'keyword'.padEnd(42)}  top\n` +
        chalk.dim('  ' + '-'.repeat(80)),
    );
    for (const r of rows) {
      const { prev, delta } = rankDelta(r, prevByKw.get(r.keyword.toLowerCase()));
      const rankStr = r.ourRank == null ? '  —' : String(r.ourRank).padStart(4);
      const dStr =
        delta == null ? '   ·' : delta > 0 ? chalk.green(`+${delta}`.padStart(4)) : delta < 0 ? chalk.red(`${delta}`.padStart(4)) : '   0';
      const kw = r.keyword.length > 42 ? r.keyword.slice(0, 41) + '…' : r.keyword;
      console.log(`  ${rankStr}  ${dStr}  ${kw.padEnd(42)}  ${r.topDomain ?? '—'}`);
      void prev;
    }
    const missing = rows.filter((r) => r.ourRank == null).length;
    console.log(
      chalk.dim(
        `\n  ${rows.length} checked · ${rows.length - missing} on page 1 · ${missing} not in top ${depth} · fresh spend ~$${spent.toFixed(4)}\n`,
      ),
    );
  }

  if (rows.length === 0) {
    console.log(chalk.yellow('  No rows to write (all SERP lookups failed); snapshots left unchanged\n'));
    return;
  }

  const snapshot: RankSnapshot = {
    meta: {
      siteId,
      generatedAt: new Date().toISOString(),
      depth,
      totalCostUsd: spent,
      schemaVersion: 1,
    },
    rows,
  };
  const dir = snapshotDir();
  mkdirSync(dir, { recursive: true });
  const day = snapshot.meta.generatedAt.slice(0, 10);
  const json = JSON.stringify(snapshot, null, 2) + '\n';
  const datedName = clusterFilter ? `${day}-${clusterFilter}.json` : `${day}.json`;
  writeFileSync(join(dir, datedName), json);
  if (!clusterFilter) writeFileSync(join(dir, 'latest.json'), json);
  else console.log(chalk.yellow(`  wrote ${datedName}; latest.json left unchanged (--cluster run)\n`));
}

main().catch((err) => {
  console.error(chalk.red(err.message || err));
  process.exit(1);
});
