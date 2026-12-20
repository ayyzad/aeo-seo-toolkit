#!/usr/bin/env tsx
/**
 * Social intelligence: organic Instagram, TikTok and Facebook posts via Firecrawl (ScrapeCreators).
 * Scrapes competitor (and optionally your own) accounts, normalizes posts, writes a
 * snapshot. The ontology matches each post's caption and transcript against the
 * site's themes, so the rules can see which angles competitors win engagement on.
 *
 * Accounts: sites/<id>/social-accounts.json. Themes: sites/<id>/ontology/maps/themes.json.
 * Needs FIRECRAWL_API_KEY; --dry-run needs nothing.
 *
 * Usage:
 *   npm run social                         # all enabled accounts
 *   npm run social -- --own-only           # your own accounts only
 *   npm run social -- --competitors-only
 *   npm run social -- --account steamwell-instagram   # single account (id or @user)
 *   npm run social -- --account steamwell_coffee --account grindhouse-tiktok
 *   npm run social -- --platform instagram
 *   npm run social -- --dry-run            # list accounts and the credit cost, no calls
 *   npm run social -- --verbose
 *   npm run social -- --force              # bypass the 7-day cache (re-spend)
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { creditsFor, isFirecrawlConfigured } from '../../shared/lib/alexandria.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';
import {
  scrapeSocialAccounts,
  buildActorInput,
  maxPagesFor,
  buildSocialSnapshot,
  writeSocialSnapshot,
  loadSocialRegistry,
  enabledAccounts,
  resolveAccounts,
  type SocialAccountConfig,
  type SocialPlatform,
} from '../../shared/social/index.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    'own-only': { type: 'boolean', default: false },
    'competitors-only': { type: 'boolean', default: false },
    /** Account id, @username, or brand — repeatable or comma-separated */
    account: { type: 'string', multiple: true },
    platform: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    verbose: { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    limit: { type: 'string' },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const ownOnly = Boolean(args['own-only']);
const competitorsOnly = Boolean(args['competitors-only']);
const dryRun = Boolean(args['dry-run']);
const verbose = Boolean(args.verbose);
const force = Boolean(args.force);
const platform = args.platform as SocialPlatform | undefined;
const limit = args.limit ? parseInt(String(args.limit), 10) : undefined;

/** Flatten --account a --account b,c -> ['a','b','c'] */
function parseAccountSelectors(): string[] {
  const raw = args.account;
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list
    .flatMap((s) => String(s).split(','))
    .map((s) => s.trim())
    .filter(Boolean);
}

async function main() {
  console.log(chalk.bold(`\n=== Social Intelligence — ${siteId} ===\n`));

  const registry = loadSocialRegistry(siteId);
  const accountSelectors = parseAccountSelectors();

  let role: 'own' | 'competitor' | undefined;
  if (ownOnly) role = 'own';
  if (competitorsOnly) role = 'competitor';
  if (ownOnly && competitorsOnly) {
    console.error(chalk.red('Use only one of --own-only / --competitors-only'));
    process.exit(1);
  }
  if (accountSelectors.length && (ownOnly || competitorsOnly)) {
    console.error(chalk.red('--account cannot be combined with --own-only / --competitors-only'));
    process.exit(1);
  }

  let accounts: SocialAccountConfig[];
  try {
    if (accountSelectors.length) {
      accounts = resolveAccounts(registry, accountSelectors);
      if (platform) accounts = accounts.filter((a) => a.platform === platform);
    } else {
      accounts = enabledAccounts(registry, { role, platform });
    }
  } catch (err: any) {
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }

  if (accounts.length === 0) {
    console.log(chalk.yellow('No accounts match filters.'));
    console.log(chalk.dim('Edit sites/' + siteId + '/social-accounts.json\n'));
    if (registry.accounts.length) {
      console.log(chalk.dim('Known accounts:'));
      for (const a of registry.accounts) {
        console.log(chalk.dim(`  ${a.id}  @${a.username}  (${a.role}, ${a.platform})`));
      }
    }
    process.exit(0);
  }

  console.log(chalk.cyan('Accounts'));
  for (const a of accounts) {
    const tag = a.role === 'own' ? chalk.green('own') : chalk.yellow('competitor');
    const off = a.enabled === false ? chalk.dim(' [disabled]') : '';
    console.log(
      `  ${tag}  ${a.platform.padEnd(10)} @${a.username.padEnd(18)} ${chalk.dim(a.brand || a.label || a.id)}${off}`,
    );
  }
  const perAccount = limit ?? registry.resultsLimit;
  const pages = maxPagesFor(perAccount);
  const firstPages = accounts.reduce((s, a) => s + creditsFor(buildActorInput(a, perAccount)), 0);
  console.log(chalk.dim(`\n  Posts per account: ${perAccount}`));
  console.log(
    chalk.dim(
      `  Cost: ${firstPages} Firecrawl credits for first pages, up to ${firstPages * pages} at ${pages} pages per account (cached calls are free)\n`,
    ),
  );

  if (dryRun) {
    console.log(chalk.dim('Dry run, no Firecrawl calls.\n'));
    return;
  }

  if (!isFirecrawlConfigured()) {
    console.error(chalk.red('FIRECRAWL_API_KEY not set in .env (npm run doctor)\n'));
    process.exit(1);
  }

  console.log(chalk.cyan('Scraping via Firecrawl…\n'));
  const result = await scrapeSocialAccounts({
    siteId,
    accountIds: accountSelectors.length ? accountSelectors : undefined,
    role: accountSelectors.length ? undefined : role,
    platform,
    resultsLimit: limit,
    verbose: true,
    force,
  });

  if (result.failed.length) {
    console.log(chalk.yellow(`\nFailed (${result.failed.length}):`));
    for (const f of result.failed) {
      console.log(chalk.yellow(`  ${f.accountId}: ${f.error.slice(0, 140)}`));
    }
  }

  const snapshot = buildSocialSnapshot({
    siteId,
    posts: result.posts,
    // Snapshot rollup uses the accounts we intended to scrape
    accounts,
    accountsFailed: result.failed.length,
  });

  const partialRun = accountSelectors.length > 0 || !!platform || !!role;
  const path = writeSocialSnapshot(snapshot, process.cwd(), {
    promote: !partialRun && result.failed.length === 0,
  });

  // ── Report ───────────────────────────────────────────────────────────
  console.log(chalk.bold('\nBy account\n'));
  console.log(
    `  ${'Role'.padEnd(11)} ${'Platform'.padEnd(10)} ${'User'.padEnd(16)} ${'Posts'.padStart(5)} ${'Eng'.padStart(8)} ${'Views'.padStart(10)}  Top post eng`,
  );
  console.log(chalk.dim(`  ${'-'.repeat(72)}`));

  for (const a of snapshot.byAccount.sort((x, y) => y.totalEngagement - x.totalEngagement)) {
    if (a.posts === 0 && !result.scraped.includes(a.accountId)) continue;
    const roleLabel = (a.role === 'own' ? 'own' : 'comp').padEnd(5);
    const role = a.role === 'own' ? chalk.green(roleLabel) : chalk.yellow(roleLabel);
    const topEng = a.topPost ? String(a.topPost.metrics.engagement) : '-';
    console.log(
      `  ${role} ${a.platform.padEnd(10)} @${a.username.padEnd(15)} ${String(a.posts).padStart(5)} ${String(a.totalEngagement).padStart(8)} ${String(a.totalViews).padStart(10)}  ${topEng}`,
    );
  }

  if (snapshot.competitive.length) {
    console.log(chalk.bold('\nOwn vs competitors\n'));
    for (const c of snapshot.competitive) {
      console.log(
        `  ${c.platform.padEnd(10)}  own eng ${chalk.green(String(c.ownEngagement))} (${c.ownPosts} posts), competitors ${chalk.yellow(String(c.competitorEngagement))} (${c.competitorPosts} posts)`,
      );
    }
  }

  console.log(chalk.bold('\nTop posts\n'));
  for (const p of snapshot.topPosts.slice(0, 10)) {
    const tag = p.role === 'own' ? chalk.green('own') : chalk.yellow('comp');
    const cap = (p.caption || '').replace(/\s+/g, ' ').slice(0, 60);
    console.log(
      `  ${tag}  ${p.platform.padEnd(9)} eng ${String(p.metrics.engagement).padStart(6)}  likes ${p.metrics.likes} comments ${p.metrics.comments}  ${chalk.dim('@' + p.username)}  ${cap}`,
    );
  }

  const withBlog = snapshot.posts.filter((p) => p.linkedPageIds.length > 0);
  if (withBlog.length) {
    console.log(chalk.bold('\nPosts linking to your pages\n'));
    for (const p of withBlog.slice(0, 8)) {
      console.log(`  ${p.platform} @${p.username} -> ${p.linkedPageIds.join(', ')}`);
    }
  }

  console.log(chalk.bold(`\nSnapshot: ${path}`));
  console.log(
    chalk.dim(
      `  ${snapshot.posts.length} posts, ${snapshot.meta.accountsScraped} accounts, ${snapshot.meta.accountsFailed} failed\n`,
    ),
  );
}

main().catch((err) => {
  console.error(chalk.red(err.message || err));
  process.exit(1);
});
