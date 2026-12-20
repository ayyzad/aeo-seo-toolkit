#!/usr/bin/env tsx
/**
 * Competitive ads intelligence via Firecrawl (Adyntel: Meta Ad Library + Google Ads Transparency).
 * Research only: what competitors say in paid creative, as theme counts the
 * decision rules read. It does not track your own ad spend.
 *
 * Config: sites/<id>/ads-intel.json (advertisers and their domains; looked up by domains[0]).
 * Themes: sites/<id>/ontology/maps/themes.json.
 * Needs FIRECRAWL_API_KEY; --dry-run needs nothing.
 *
 * Usage:
 *   npm run ads-intel
 *   npm run ads-intel -- --platform meta
 *   npm run ads-intel -- --platform google
 *   npm run ads-intel -- --advertiser fetch
 *   npm run ads-intel -- --dry-run
 *   npm run ads-intel -- --force           # bypass the 7-day cache (re-spend)
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { isFirecrawlConfigured } from '../../shared/lib/alexandria.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';
import {
  adsCallCredits,
  loadAdsIntelConfig,
  planAdsCalls,
  scrapeAdsIntel,
  writeAdsIntelSnapshot,
  type AdPlatform,
} from '../../shared/ads-intel/index.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    platform: { type: 'string' },
    advertiser: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    verbose: { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const dryRun = Boolean(args['dry-run']);
const verbose = Boolean(args.verbose);
const force = Boolean(args.force);
const platformArg = args.platform as string | undefined;
const advertiserArg = args.advertiser as string | undefined;

async function main() {
  console.log(chalk.bold(`\n=== Competitive Ads Intel — ${siteId} ===\n`));

  const config = loadAdsIntelConfig(siteId);
  const platforms: AdPlatform[] = platformArg
    ? [platformArg as AdPlatform]
    : ['meta', 'google'];

  if (platforms.some((p) => p !== 'meta' && p !== 'google')) {
    console.error(chalk.red('--platform must be meta or google'));
    process.exit(1);
  }

  const advertisers = config.advertisers.filter((a) => {
    if (a.enabled === false) return false;
    if (advertiserArg) {
      return (
        a.id === advertiserArg ||
        a.name.toLowerCase().includes(advertiserArg.toLowerCase())
      );
    }
    return true;
  });

  console.log(chalk.cyan('Config'));
  console.log(chalk.dim(`  Platforms:    ${platforms.join(', ')}`));
  console.log(chalk.dim(`  Country:      ${config.country}`));
  console.log(chalk.dim(`  Max ads/adv:  ${config.maxAdsPerAdvertiser}`));
  console.log();
  console.log(chalk.cyan('Advertisers'));
  for (const a of advertisers) {
    const role = a.role === 'own' ? chalk.green('own') : chalk.yellow('comp');
    console.log(`  ${role}  ${a.name.padEnd(18)} domain=${a.domains?.[0] || '-'}${a.facebookUrl ? ` facebook=${a.facebookUrl}` : ''}`);
  }
  console.log();

  if (advertisers.length === 0) {
    console.log(chalk.yellow('No advertisers to scrape.'));
    console.log(chalk.dim(`Edit sites/${siteId}/ads-intel.json (see docs/sources/ads-and-social.md)\n`));
    return;
  }

  const calls = planAdsCalls(config, advertisers, platforms);
  const credits = calls.reduce((s, c) => s + adsCallCredits(c), 0);
  console.log(
    chalk.dim(
      `Cost: up to ${credits} Firecrawl credits for ${calls.length} calls (an empty page and cached calls are free)\n`,
    ),
  );

  if (dryRun) {
    console.log(chalk.dim('Dry run, no Firecrawl calls.\n'));
    return;
  }

  if (!isFirecrawlConfigured()) {
    console.error(chalk.red('FIRECRAWL_API_KEY not set in .env (see .env.example)\n'));
    process.exit(1);
  }

  console.log(chalk.cyan('Reading ad libraries via Firecrawl…\n'));
  console.log(
    chalk.dim(
      'Note: public ad libraries (Meta Ad Library, Google Ads Transparency), competitive research only.\n',
    ),
  );

  const snapshot = await scrapeAdsIntel({
    siteId,
    platforms,
    advertiserIds: advertiserArg
      ? advertisers.map((a) => a.id)
      : undefined,
    verbose: verbose || true,
    force,
  });

  const path = writeAdsIntelSnapshot(snapshot, process.cwd(), {
    promote: !platformArg && !advertiserArg && snapshot.meta.advertisersFailed === 0,
  });

  console.log(chalk.bold('\nBy advertiser\n'));
  console.log(
    `  ${'Role'.padEnd(6)} ${'Name'.padEnd(18)} ${'Meta'.padStart(5)} ${'Google'.padStart(7)}  Themes`,
  );
  console.log(chalk.dim(`  ${'─'.repeat(70)}`));
  for (const a of snapshot.byAdvertiser) {
    if (a.metaAds + a.googleAds === 0) continue;
    const role = (a.role === 'own' ? 'own' : 'comp').padEnd(5);
    const roleC = a.role === 'own' ? chalk.green(role) : chalk.yellow(role);
    console.log(
      `  ${roleC} ${a.name.padEnd(18)} ${String(a.metaAds).padStart(5)} ${String(a.googleAds).padStart(7)}  ${a.topThemes.join(', ') || '-'}`,
    );
  }

  if (snapshot.competitiveThemes.length) {
    console.log(chalk.bold('\nCompetitive messaging themes\n'));
    for (const t of snapshot.competitiveThemes.slice(0, 10)) {
      console.log(`  ${t.theme.padEnd(16)} ${String(t.count).padStart(3)} ads`);
      for (const ex of t.examples.slice(0, 1)) {
        console.log(chalk.dim(`    “${ex}”`));
      }
    }
  }

  console.log(chalk.bold('\nSample ads\n'));
  for (const ad of snapshot.ads.slice(0, 12)) {
    const plat = ad.platform === 'meta' ? 'meta  ' : 'google';
    const who = ad.role === 'own' ? chalk.green(ad.advertiserName) : chalk.yellow(ad.advertiserName);
    const text = (ad.headline || ad.body || '').replace(/\s+/g, ' ').slice(0, 70);
    console.log(`  ${plat}  ${who.padEnd(22)} ${text}`);
    if (ad.themes.length) console.log(chalk.dim(`         themes: ${ad.themes.join(', ')}`));
    if (ad.landingUrl) console.log(chalk.dim(`         → ${ad.landingUrl.slice(0, 70)}`));
  }

  console.log(chalk.bold('\nAngles for SEO and AEO content\n'));
  for (const a of snapshot.angles) {
    console.log(`  - ${a}`);
  }

  console.log(chalk.bold(`\nSnapshot: ${path}`));
  console.log(
    chalk.dim(
      `  ${snapshot.ads.length} ads, ${snapshot.meta.advertisersScraped} runs ok, ${snapshot.meta.advertisersFailed} failed\n`,
    ),
  );
}

main().catch((err) => {
  console.error(chalk.red(err.message || err));
  process.exit(1);
});
