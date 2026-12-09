#!/usr/bin/env tsx
/**
 * Review Workflow — Retroactive optimization orchestrator
 *
 * 1. Run check-meta (status of previous excerpt optimizations)
 * 2. Run check-content (status of previous content enhancements)
 * 3. Run optimize-meta (fix excerpts for low-CTR articles)
 * 4. Run optimize-content diagnosis
 * 5. Enhance top N flagged articles by severity
 *
 * Usage:
 *   npm run review                     # full review + optimize cycle
 *   npm run review -- --diagnose-only  # checks + diagnosis only, no optimization
 *   npm run review -- --max-enhance 5  # enhance up to 5 articles (default 3)
 *   npm run review -- --dry-run        # don't write drafts
 */

import chalk from 'chalk';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getSite } from '../../shared/sites/registry.js';
import { requireGscSiteUrl } from '../../shared/sites/analytics.js';
import { assertSafeId, DEFAULT_SITE_ID, isSafeId } from '../safe-args.js';
import { diagnoseArticles, printDiagnosisReport, type ArticleDiagnosis } from '../optimize/diagnose.js';

const COOLDOWN_DAYS = 3;

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    'diagnose-only': { type: 'boolean', default: false },
    'max-enhance': { type: 'string', default: '3' },
    'dry-run': { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = assertSafeId((args.site as string) || DEFAULT_SITE_ID, 'site id');
const diagnoseOnly = args['diagnose-only'] ?? false;
const maxEnhance = parseInt(String(args['max-enhance'] ?? '3'), 10);
const dryRun = args['dry-run'] ?? false;

/** Run `npm run <script> -- <args…>` with an argv array (no shell). */
function run(script: string, scriptArgs: string[]): void {
  console.log(chalk.dim(`\n$ npm run ${script} -- ${scriptArgs.join(' ')}\n`));
  const result = spawnSync('npm', ['run', script, '--', ...scriptArgs], { stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    // Don't abort workflow if a check script fails (e.g. no log file yet)
    console.log(chalk.yellow('  (step completed with warnings)'));
  }
}

function getRecentlyOptimizedSlugs(siteId: string): Set<string> {
  const slugs = new Set<string>();
  const now = Date.now();
  const cooldownMs = COOLDOWN_DAYS * 86400000;

  for (const logName of ['meta-optimization-log.json', 'content-optimization-log.json']) {
    const logPath = join('sites', siteId, logName);
    if (!existsSync(logPath)) continue;
    try {
      const entries: Array<{ slug: string; date: string }> = JSON.parse(readFileSync(logPath, 'utf-8'));
      for (const entry of entries) {
        if (now - new Date(entry.date).getTime() < cooldownMs) {
          slugs.add(entry.slug);
        }
      }
    } catch {
      // Skip malformed logs
    }
  }
  return slugs;
}

function sortBySeverity(articles: ArticleDiagnosis[]): ArticleDiagnosis[] {
  const signalOrder: Record<string, number> = {
    diverging: 0,
    declining: 1,
    'striking-distance': 2,
  };

  return [...articles].sort((a, b) => {
    const orderA = signalOrder[a.signal] ?? 99;
    const orderB = signalOrder[b.signal] ?? 99;
    if (orderA !== orderB) return orderA - orderB;
    return b.impressions - a.impressions;
  });
}

async function main() {
  const site = getSite(siteId);
  const gscSiteUrl = requireGscSiteUrl(site);

  console.log(chalk.bold(`\n=== Review Workflow — ${site.displayName} ===\n`));

  // Step 1: Check previous meta optimizations
  const metaLogPath = join('sites', siteId, 'meta-optimization-log.json');
  if (existsSync(metaLogPath)) {
    console.log(chalk.cyan('Step 1: Checking previous meta optimizations'));
    run('check-meta', ['--site', siteId]);
  } else {
    console.log(chalk.dim('Step 1: No meta optimization history yet — skipping check\n'));
  }

  // Step 2: Check previous content optimizations
  const contentLogPath = join('sites', siteId, 'content-optimization-log.json');
  if (existsSync(contentLogPath)) {
    console.log(chalk.cyan('Step 2: Checking previous content optimizations'));
    run('check-content', ['--site', siteId]);
  } else {
    console.log(chalk.dim('Step 2: No content optimization history yet — skipping check\n'));
  }

  // Step 3: Run meta optimizer
  console.log(chalk.cyan('Step 3: Running meta optimizer'));
  run('optimize-meta', ['--site', siteId, ...(dryRun ? ['--dry-run'] : [])]);

  // Step 4: Diagnose content
  console.log(chalk.cyan('\nStep 4: Content diagnosis\n'));
  console.log(chalk.dim('Fetching GSC data and computing trends...\n'));

  const diagnoses = await diagnoseArticles(gscSiteUrl, 20);
  printDiagnosisReport(diagnoses);

  const flagged = diagnoses.filter(
    (d) => d.signal === 'diverging' || d.signal === 'declining' || d.signal === 'striking-distance',
  );

  if (flagged.length === 0) {
    console.log(chalk.green('No articles flagged for content enhancement.'));
    console.log(chalk.bold(chalk.green(`\n=== Review complete ===\n`)));
    return;
  }

  if (diagnoseOnly) {
    console.log(chalk.yellow(`${flagged.length} article(s) flagged. Run without --diagnose-only to enhance.\n`));
    console.log(chalk.bold(chalk.green(`\n=== Review complete ===\n`)));
    return;
  }

  // Step 5: Enhance top N by severity (respecting cooldown)
  const recentlyOptimized = getRecentlyOptimizedSlugs(siteId);
  const eligible = flagged.filter((d) => {
    if (recentlyOptimized.has(d.slug)) {
      console.log(chalk.dim(`  Skipping ${d.slug} — optimized within last ${COOLDOWN_DAYS} days`));
      return false;
    }
    return true;
  });

  const sorted = sortBySeverity(eligible);
  const toEnhance = sorted.slice(0, maxEnhance);

  console.log(chalk.cyan(`\nStep 5: Enhancing top ${toEnhance.length} of ${flagged.length} flagged articles\n`));

  for (let i = 0; i < toEnhance.length; i++) {
    const article = toEnhance[i];
    console.log(chalk.bold(`\n--- Enhancement ${i + 1}/${toEnhance.length}: ${article.slug} (${article.signal}, ${article.impressions} imp) ---`));

    if (!isSafeId(article.slug)) {
      console.log(chalk.yellow(`  Skipping unsafe slug ${JSON.stringify(article.slug)}`));
      continue;
    }
    run('optimize-content', ['--site', siteId, '--slug', article.slug, ...(dryRun ? ['--dry-run'] : [])]);
  }

  if (eligible.length > maxEnhance) {
    console.log(chalk.dim(`\n  ${eligible.length - maxEnhance} additional eligible articles not enhanced (increase with --max-enhance)`));
  }
  if (recentlyOptimized.size > 0) {
    const cooledDown = flagged.length - eligible.length;
    if (cooledDown > 0) {
      console.log(chalk.dim(`  ${cooledDown} article(s) skipped due to ${COOLDOWN_DAYS}-day cooldown`));
    }
  }

  console.log(chalk.bold(chalk.green(`\n=== Review complete ===\n`)));
}

main().catch((err) => {
  console.error(chalk.red(err.message));
  process.exit(1);
});
