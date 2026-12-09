#!/usr/bin/env tsx
/**
 * Content Optimizer
 *
 * GSC-driven content enhancement. Two phases:
 *   Phase 1: Diagnose — pull daily GSC data, compute trends, classify signals
 *   Phase 2: Enhance — scrape competitors, prescribe + generate improvements, save a draft
 *
 * Usage:
 *   npm run optimize-content                              # full run, all articles
 *   npm run optimize-content -- --diagnose-only           # report only
 *   npm run optimize-content -- --slug my-article         # target one article
 *   npm run optimize-content -- --min-impressions 20      # threshold (default 20)
 *   npm run optimize-content -- --dry-run                 # don't create drafts
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { getSite, loadSiteBrandKit } from '../../shared/sites/registry.js';
import { requireGscSiteUrl } from '../../shared/sites/analytics.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';
import { diagnoseArticles, printDiagnosisReport } from '../optimize/diagnose.js';
import { enhanceArticle, type ContentEnhancement } from '../optimize/enhance.js';
import { saveOptLog, loadOptLog } from '../optimize/meta-shared.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    slug: { type: 'string' },
    'diagnose-only': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'min-impressions': { type: 'string', default: '20' },
    verbose: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const diagnoseOnly = args['diagnose-only'] ?? false;
const dryRun = (args['dry-run'] ?? false) as boolean;
const targetSlug = args.slug as string | undefined;
const minImpressions = parseInt(String(args['min-impressions'] ?? '20'), 10);
const verbose = args.verbose ?? false;

async function main() {
  const site = getSite(siteId);
  const brandKit = loadSiteBrandKit(siteId);
  const gscSiteUrl = requireGscSiteUrl(site);

  console.log(chalk.bold(`\nContent Optimizer — ${site.displayName}`));
  console.log(chalk.dim(`Mode: ${dryRun ? 'DRY RUN' : diagnoseOnly ? 'DIAGNOSE ONLY' : 'WRITE DRAFTS (nothing goes live)'} | Min impressions: ${minImpressions}\n`));

  // Phase 1: Diagnose
  console.log(chalk.cyan('Phase 1: Diagnosis\n'));
  console.log(chalk.dim('Fetching GSC data and computing trends...'));

  const diagnoses = await diagnoseArticles(gscSiteUrl, minImpressions, targetSlug);
  printDiagnosisReport(diagnoses);

  const flagged = diagnoses.filter(
    (d) => d.signal === 'diverging' || d.signal === 'declining' || d.signal === 'striking-distance',
  );

  if (flagged.length === 0) {
    console.log(chalk.green('No articles flagged for content enhancement.'));
    return;
  }

  if (diagnoseOnly) {
    console.log(chalk.yellow(`${flagged.length} article(s) flagged. Run without --diagnose-only to enhance.`));
    return;
  }

  // Phase 2: Enhance
  console.log(chalk.cyan(`\nPhase 2: Enhancement (${flagged.length} articles)\n`));

  const results: ContentEnhancement[] = [];
  const today = new Date().toISOString().slice(0, 10);

  for (const diagnosis of flagged) {
    console.log(chalk.bold(`\n  Enhancing: ${diagnosis.slug}`));
    console.log(chalk.dim(`    Signal: ${diagnosis.signal} | Position: ${diagnosis.position.toFixed(1)} | Top query: "${diagnosis.topQuery}"`));

    try {
      const result = await enhanceArticle(site, diagnosis, brandKit, dryRun);

      if (result) {
        results.push(result);
      }
    } catch (err: any) {
      console.log(chalk.red(`    Failed: ${err.message}`));
      if (verbose) console.error(err.stack);
    }
  }

  // Log results
  if (results.length > 0 && !dryRun) {
    const log = loadOptLog(siteId, 'content-optimization-log.json');

    for (const result of results) {
      const diagnosis = flagged.find((d) => d.slug === result.slug)!;
      const idx = (log as any[]).findIndex((e: any) => e.slug === result.slug);
      if (idx !== -1) log.splice(idx, 1);

      (log as any[]).push({
        slug: result.slug,
        title: result.title,
        date: today,
        signal: diagnosis.signal,
        prescription: result.prescription,
        sectionsAdded: result.prescription.sections_to_add.length,
        sectionsStrengthened: result.prescription.sections_to_strengthen.length,
        outdatedUpdated: result.prescription.outdated_content.length,
        excerptChanged: result.newExcerpt !== null,
        sanityDraftId: result.sanityDraftId || '',
        gscAtOptimization: {
          impressions: diagnosis.impressions,
          clicks: diagnosis.clicks,
          ctr: diagnosis.ctr,
          position: diagnosis.position,
          impressionSlope: diagnosis.impressionSlope,
          positionSlope: diagnosis.positionSlope,
        },
      });
    }

    saveOptLog(siteId, log, 'content-optimization-log.json');
    console.log(chalk.dim(`\n  Log saved to sites/${siteId}/content-optimization-log.json`));
  }

  // Summary
  console.log(chalk.bold('\n── Summary ──'));
  console.log(`  Diagnosed: ${diagnoses.length} articles`);
  console.log(`  Flagged: ${flagged.length}`);
  console.log(`  Enhanced: ${chalk.green(String(results.length))}`);
  if (dryRun) console.log(chalk.yellow('  (dry run — no drafts created)'));
  console.log('');
}

main().catch((err) => {
  console.error(chalk.red(err.message));
  process.exit(1);
});
