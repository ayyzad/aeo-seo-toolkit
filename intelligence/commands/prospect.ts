#!/usr/bin/env tsx
/**
 * Citation / link prospecting from the last full AEO scan.
 *
 * Free by default (AEO history + a few Serper resource SERPs). Pass
 * --backlinks to attach DataForSEO referring-domain counts (paid).
 *
 * Does not invent emails or contact names.
 *
 * Usage:
 *   npm run prospect
 *   npm run prospect -- --backlinks --max-cost 100   (Firecrawl credits, 11 a domain)
 *   npm run prospect -- --dry-run
 *   npm run prospect -- --json
 */

import chalk from 'chalk';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { getBacklinksSummary, isDataForSeoConfigured } from '../../shared/lib/dataforseo.js';
import { searchGoogle } from '../../shared/lib/serper.js';
import { getCachedSerp, setCachedSerp } from '../../shared/db.js';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { citationTargetsFromSnapshot } from '../aeo/citation-targets.js';
import { findLastFullSnapshot, loadAeoHistory } from '../aeo/report.js';
import { hostnameOf } from '../hydrate/cluster-serp.js';
import {
  buildProspectRows,
  renderProspectMarkdown,
  resourceQueries,
  type ProspectRow,
} from '../prospect-lib.js';
import type { BacklinkSummary } from '../../shared/lib/dataforseo.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    limit: { type: 'string', default: '10' },
    backlinks: { type: 'boolean', default: false },
    'max-cost': { type: 'string', default: '100' },
    'dry-run': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const limit = parseInt(String(args.limit ?? '10'), 10);
const wantBacklinks = Boolean(args.backlinks);
const maxCost = parseFloat(String(args['max-cost'] ?? '100'));
const dryRun = Boolean(args['dry-run']);
const asJson = Boolean(args.json);
const force = Boolean(args.force);

async function main() {
  const site = getSite(siteId);
  console.log(chalk.bold(`\n=== Citation prospects — ${site.displayName} ===\n`));

  const history = loadAeoHistory(siteId);
  const snap = findLastFullSnapshot(history);
  if (!snap) {
    console.error(chalk.red('No full AEO scan in aeo-history.json. Run `npm run aeo-monitor` first.\n'));
    process.exit(1);
  }
  console.log(chalk.dim(`  Last full scan: ${snap.scannedAt}`));

  const targets = citationTargetsFromSnapshot(snap, limit);
  if (!targets.length) {
    console.log(chalk.yellow('  No citation targets on that scan (we were cited everywhere, or engines cited nothing).\n'));
    return;
  }

  for (const t of targets) {
    console.log(`  ${String(t.missedPrompts).padStart(2)} misses  ${t.domain.padEnd(28)}  ${t.examplePrompt.slice(0, 50)}`);
  }
  console.log();

  if (dryRun) {
    console.log(chalk.dim('  (dry-run — no Firecrawl / backlinks spend)\n'));
    return;
  }

  const resourceUrls = new Map<string, string[]>();
  const queries = [...new Set(targets.slice(0, 5).flatMap((t) => resourceQueries(t.examplePrompt)))].slice(0, 8);
  for (const q of queries) {
    try {
      let serp = getCachedSerp(siteId, q);
      if (!serp) {
        serp = await searchGoogle(q);
        setCachedSerp(siteId, q, serp);
      }
      for (const r of serp.organic ?? []) {
        const host = hostnameOf(r.url);
        if (!host || host.includes(site.domain.replace(/^www\./, ''))) continue;
        const list = resourceUrls.get(host) ?? [];
        if (list.length < 3 && !list.includes(r.url)) list.push(r.url);
        resourceUrls.set(host, list);
      }
    } catch (err: any) {
      console.log(chalk.yellow(`  Google search "${q}": ${String(err?.message).slice(0, 100)}`));
    }
  }

  const backlinks = new Map<string, BacklinkSummary | null>();
  let spent = 0;
  if (wantBacklinks) {
    if (!isDataForSeoConfigured()) {
      console.log(chalk.yellow('  --backlinks skipped: FIRECRAWL_API_KEY not set (DataForSEO goes through Firecrawl)'));
    } else {
      for (const t of targets.slice(0, 8)) {
        if (spent >= maxCost) break;
        try {
          let hit = false;
          const { summary, cost } = await getBacklinksSummary(t.domain, {
            force,
            onCacheHit: () => {
              hit = true;
            },
          });
          if (!hit) spent += cost;
          backlinks.set(t.domain, summary);
        } catch (err: any) {
          console.log(chalk.yellow(`  backlinks ${t.domain}: ${String(err?.message).slice(0, 100)}`));
        }
      }
      console.log(chalk.dim(`  Backlinks spend ${spent} Firecrawl credits`));
    }
  }

  const rows: ProspectRow[] = buildProspectRows(targets, backlinks, resourceUrls);
  const generatedAt = new Date().toISOString();
  const md = renderProspectMarkdown(rows, generatedAt);
  const dir = resolve(getSiteDir(siteId), 'research');
  mkdirSync(dir, { recursive: true });
  const out = resolve(dir, `citation-prospects.md`);
  writeFileSync(out, md);

  if (asJson) {
    console.log(JSON.stringify({ scannedAt: snap.scannedAt, rows }, null, 2));
  } else {
    console.log(chalk.bold(`Wrote ${out}\n`));
    console.log(chalk.dim('Visit the resource URLs for a contact path. Do not invent emails.\n'));
  }
}

main().catch((err) => {
  console.error(chalk.red(err.message || err));
  process.exit(1);
});
