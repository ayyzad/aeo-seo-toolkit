#!/usr/bin/env tsx
/**
 * Competitor content intelligence — Exa semantic discovery (any content type).
 * Surfaces what competitors publish (sites, help, product pages, roundups, etc.)
 * and differentiation angles. Optional Firecrawl only if Exa returns no body text.
 *
 * Usage:
 *   npm run competitor-content
 *   npm run competitor-content -- --competitor Fetch
 *   npm run competitor-content -- --no-firecrawl
 *   npm run competitor-content -- --dry-run
 *   npm run competitor-content -- --verbose
 *   npm run competitor-content -- --force  # bypass Exa/Firecrawl cache (re-spend)
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { exaSearchRequest, isExaConfigured } from '../../shared/lib/exa.js';
import { firecrawlSearchCredits } from '../../shared/lib/firecrawl-search.js';
import {
  loadCompetitorContentConfig,
  buildExaQueries,
  scanCompetitorContent,
  writeCompetitorContentSnapshot,
} from '../../shared/competitor-content/index.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    competitor: { type: 'string' },
    'no-firecrawl': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    verbose: { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const competitorFilter = args.competitor as string | undefined;
const skipFirecrawl = Boolean(args['no-firecrawl']);
const dryRun = Boolean(args['dry-run']);
const verbose = Boolean(args.verbose);
const force = Boolean(args.force);

async function main() {
  console.log(chalk.bold(`\n=== Competitor Content Intel (Firecrawl search) — ${siteId} ===\n`));

  const config = loadCompetitorContentConfig(siteId);
  const queries = buildExaQueries(config).filter((q) =>
    competitorFilter ? q.toLowerCase().includes(competitorFilter.toLowerCase()) : true,
  );

  console.log(chalk.cyan('Config'));
  console.log(chalk.dim(`  Engine: Firecrawl web search (+ page contents)`));
  console.log(chalk.dim(`  Competitors: ${config.competitors.map((c) => c.name).join(', ')}`));
  console.log(chalk.dim(`  Queries: ${queries.length} (base + per-brand probes)`));
  console.log(chalk.dim(`  Firecrawl fallback: ${config.firecrawlFallback && !skipFirecrawl ? 'on' : 'off'}`));
  console.log();

  if (dryRun) {
    for (const q of queries.slice(0, 20)) console.log(chalk.dim(`  · ${q}`));
    if (queries.length > 20) console.log(chalk.dim(`  … +${queries.length - 20} more`));
    // Same passes as scan.ts: open web, plus a domain-restricted pass when competitors list domains.
    const passes = config.competitors.some((c) => c.domains?.length) ? 2 : 1;
    const perSearch = firecrawlSearchCredits(exaSearchRequest('', { numResults: config.maxResultsPerQuery }).limit);
    console.log(chalk.dim(`\nDry run — no Firecrawl calls. A run would cost up to ~${queries.length * passes * perSearch} Firecrawl credits (${queries.length * passes} searches; cached ones are free).\n`));
    return;
  }

  if (!isExaConfigured()) {
    console.error(chalk.red('FIRECRAWL_API_KEY not set in .env (npm run doctor)\n'));
    process.exit(1);
  }

  console.log(chalk.cyan('Discovering content via Firecrawl search…\n'));
  const snapshot = await scanCompetitorContent({
    siteId,
    skipFirecrawl,
    competitorFilter,
    verbose: verbose || true,
    force,
  });

  const path = writeCompetitorContentSnapshot(snapshot, process.cwd(), { promote: !competitorFilter });

  console.log(chalk.bold('\nBy competitor\n'));
  const comps = Object.entries(snapshot.byCompetitor).sort((a, b) => b[1] - a[1]);
  if (comps.length === 0) {
    console.log(chalk.dim('  (no domain/title matches to configured competitors)'));
  } else {
    for (const [name, n] of comps) {
      console.log(`  ${chalk.yellow(name.padEnd(20))} ${n} pieces`);
    }
  }

  console.log(chalk.bold('\nBy domain\n'));
  for (const [d, n] of Object.entries(snapshot.byDomain).sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    console.log(`  ${d.padEnd(28)} ${n}`);
  }

  console.log(chalk.bold('\nContent\n'));
  for (const p of snapshot.pages.slice(0, 18)) {
    const body = p.hasContent ? chalk.green(p.contentSource || 'text') : chalk.dim('title-only');
    const who = p.competitor ? chalk.yellow(p.competitor) : chalk.dim('third-party');
    const tags = p.signals.themes.join(',');
    console.log(`  ${body.padEnd(18)} ${who.padEnd(22)} ${p.title.slice(0, 50)}`);
    if (tags) console.log(chalk.dim(`           themes: ${tags} | ${p.signals.wordCount} words`));
    console.log(chalk.dim(`           ${p.url}`));
  }

  console.log(chalk.bold('\nDifferentiation angles\n'));
  for (const a of snapshot.angles) {
    console.log(`  • ${a}`);
  }

  console.log(chalk.bold(`\nSnapshot: ${path}`));
  console.log(
    chalk.dim(
      `  ${snapshot.meta.pagesDiscovered} urls · ${snapshot.meta.pagesWithContent} with body · ${snapshot.meta.queriesRun} queries · source=${snapshot.meta.source}\n`,
    ),
  );
}

main().catch((err) => {
  console.error(chalk.red(err.message || err));
  process.exit(1);
});
