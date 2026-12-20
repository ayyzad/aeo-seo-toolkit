#!/usr/bin/env tsx
/**
 * Reddit community intelligence via Firecrawl (ScrapeCreators Reddit search, subreddit feeds, comments).
 * Brand mentions, competitor chatter, pain points, opportunity angles.
 *
 * Usage:
 *   npm run reddit
 *   npm run reddit -- --searches-only
 *   npm run reddit -- --dry-run
 *   npm run reddit -- --verbose
 *   npm run reddit -- --force              # bypass the 7-day cache (re-spend)
 *   npm run reddit -- --outreach           # ranked follow-up URLs from latest snapshot
 *   npm run reddit -- --outreach --limit 15
 */

import chalk from 'chalk';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { estimateCredits, isFirecrawlConfigured } from '../../shared/lib/alexandria.js';
import {
  buildRedditOutreachList,
  loadRedditConfig,
  planRedditCalls,
  readRedditSnapshot,
  renderRedditOutreachMarkdown,
  scrapeRedditIntel,
  writeRedditSnapshot,
} from '../../shared/reddit/index.js';
import { getSiteDir } from '../../shared/sites/registry.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    'searches-only': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    verbose: { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    outreach: { type: 'boolean', default: false },
    limit: { type: 'string', default: '25' },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const searchesOnly = Boolean(args['searches-only']);
const dryRun = Boolean(args['dry-run']);
const verbose = Boolean(args.verbose);
const force = Boolean(args.force);
const outreachOnly = Boolean(args.outreach);
const outreachLimit = parseInt(String(args.limit ?? '25'), 10);

function writeOutreachFromSnapshot(
  snapshot: NonNullable<ReturnType<typeof readRedditSnapshot>>,
): string {
  const targets = buildRedditOutreachList(snapshot, { limit: outreachLimit });
  const md = renderRedditOutreachMarkdown(siteId, snapshot, targets);
  const dir = join(getSiteDir(siteId), 'research');
  mkdirSync(dir, { recursive: true });
  const outPath = resolve(dir, 'reddit-outreach.md');
  writeFileSync(outPath, md + '\n');

  console.log(chalk.bold(`\nReddit outreach — top ${targets.length}\n`));
  targets.forEach((t, i) => {
    const sub = t.subreddit ? `r/${t.subreddit}` : '';
    console.log(`${chalk.bold(`${i + 1}.`)} ${sub} [${t.kind}] ${t.title.slice(0, 70)}`);
    console.log(chalk.dim(`   ${t.why}`));
    console.log(chalk.green(`   ${t.url}`));
  });
  console.log(chalk.bold(`\nWrote ${outPath}\n`));
  return outPath;
}

async function main() {
  console.log(chalk.bold(`\n=== Reddit Intelligence — ${siteId} ===\n`));

  if (outreachOnly) {
    const snapshot = readRedditSnapshot(siteId);
    if (!snapshot) {
      console.error(
        chalk.red(
          `No reddit snapshot for ${siteId}. Run: npm run reddit\n`,
        ),
      );
      process.exit(1);
    }
    console.log(
      chalk.dim(
        `  Snapshot ${snapshot.meta.generatedAt} · ${snapshot.meta.itemsCollected} items\n`,
      ),
    );
    writeOutreachFromSnapshot(snapshot);
    return;
  }

  const config = loadRedditConfig(siteId);
  console.log(chalk.cyan('Config'));
  console.log(chalk.dim(`  Brand terms: ${config.brandTerms.join(', ')}`));
  console.log(chalk.dim(`  Competitors: ${config.competitorTerms.slice(0, 6).join(', ')}…`));
  console.log(chalk.dim(`  Pain queries: ${config.painPointQueries.length}`));
  console.log(chalk.dim(`  Subreddits: ${config.subreddits.join(', ')}`));
  const plan = planRedditCalls(config, { searchesOnly });
  const base = estimateCredits(plan.calls);
  console.log(
    chalk.dim(
      `  Cost: ${base} Firecrawl credits for ${plan.calls.length} calls, up to ${base + plan.maxCommentThreads} with comment threads (cached calls are free)`,
    ),
  );
  console.log();

  if (dryRun) {
    console.log(chalk.dim('Dry run — no Firecrawl calls.\n'));
    return;
  }

  if (!isFirecrawlConfigured()) {
    console.error(chalk.red('FIRECRAWL_API_KEY not set in .env\n'));
    process.exit(1);
  }

  console.log(chalk.cyan('Scraping Reddit via Firecrawl…\n'));
  const snapshot = await scrapeRedditIntel({
    siteId,
    searchesOnly,
    verbose: verbose || true,
    force,
  });

  const path = writeRedditSnapshot(snapshot, process.cwd(), {
    promote: !searchesOnly && snapshot.meta.searchesRun > 0 && snapshot.items.length > 0,
  });

  console.log(chalk.bold('\nRollup\n'));
  console.log(`  Items:              ${snapshot.meta.itemsCollected}`);
  console.log(`  Brand mentions:     ${chalk.green(String(snapshot.rollup.brandMentions))}`);
  console.log(`  Competitor hits:    ${chalk.yellow(String(snapshot.rollup.competitorMentions))}`);

  const comps = Object.entries(snapshot.rollup.byCompetitor).sort((a, b) => b[1] - a[1]).slice(0, 8);
  if (comps.length) {
    console.log(chalk.bold('\nCompetitors in thread\n'));
    for (const [name, n] of comps) {
      console.log(`  ${name.padEnd(22)} ${n}`);
    }
  }

  const subs = Object.entries(snapshot.rollup.bySubreddit).sort((a, b) => b[1] - a[1]).slice(0, 8);
  if (subs.length) {
    console.log(chalk.bold('\nSubreddits\n'));
    for (const [name, n] of subs) {
      console.log(`  r/${name.padEnd(20)} ${n}`);
    }
  }

  const byKind = (kind: string) =>
    snapshot.signals.filter((s) => s.kind === kind).slice(0, 5);

  for (const [label, kind] of [
    ['Brand mentions', 'brand-mention'],
    ['Pain points', 'pain-point'],
    ['Opportunity angles', 'opportunity-angle'],
    ['Competitor chatter', 'competitor-mention'],
  ] as const) {
    const list = byKind(kind);
    if (!list.length) continue;
    console.log(chalk.bold(`\n${label}\n`));
    for (const s of list) {
      const sub = s.subreddit ? `r/${s.subreddit}` : '';
      console.log(`  ${chalk.dim(sub.padEnd(16))} ${s.summary}`);
      if (s.url) console.log(chalk.dim(`    ${s.url}`));
    }
  }

  console.log(chalk.bold(`\nSnapshot: ${path}`));
  console.log(
    chalk.dim(
      `  ${snapshot.signals.length} signals · ${snapshot.meta.searchesRun} calls\n`,
    ),
  );

  // Always refresh outreach list after a successful scrape
  writeOutreachFromSnapshot(snapshot);
}

main().catch((err) => {
  console.error(chalk.red(err.message || err));
  process.exit(1);
});
