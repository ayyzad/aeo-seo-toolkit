#!/usr/bin/env tsx
/**
 * Queue Hydrator v2: Intelligence-driven queue hydration from AEO gap themes.
 *
 * Pipeline:
 *   Stage 1: Theme Expansion — Claude refines each gap theme into 1-3 article targets
 *   Stage 2: Coverage Check — Dedup + Serper overlap check to drop duplicates
 *   Stage 3: Keyword scoring — DataForSEO volume / KD / intent (skipped if unconfigured)
 *   Stage 4: SERP-overlap clustering — merge targets that would compete for the same page
 *
 * Usage:
 *   npm run hydrate                                        # autonomous, all sites
 *   npm run hydrate -- --site example-site                 # single site
 *   npm run hydrate -- --cluster espresso-machines-guides
 *   npm run hydrate -- --dry-run                           # preview only
 *   npm run hydrate -- --interactive                       # preview + pick
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { getSite, listSites } from '../../shared/sites/registry.js';
import { addToQueue } from '../../shared/lib/queue.js';
import { readGapFile } from '../aeo/gaps.js';
import { expandTheme } from '../hydrate/expand.js';
import { mapLimit } from '../../shared/lib/concurrency.js';
import { checkCoverage } from '../hydrate/coverage.js';
import { scoreHydrateTargets } from '../hydrate/score-keywords.js';
import { clusterBySerpOverlap } from '../hydrate/cluster-serp.js';
import { interactiveSelect, dryRunPreview } from '../hydrate/interactive.js';
import { pausedReason } from '../../shared/lib/cluster-registry.js';
import type { ArticleTarget } from '../hydrate/types.js';

// ---------------------------------------------------------------------------
// CLI Args
// ---------------------------------------------------------------------------

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    cluster: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    interactive: { type: 'boolean', default: false },
  },
  strict: false,
});

const dryRun = args['dry-run'] ?? false;
const interactive = args['interactive'] ?? false;

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function hydrateSite(siteId: string, filterCluster?: string): Promise<void> {
  const site = getSite(siteId);
  const contentTypeNames = site.contentTypes.map(ct => ct.name);

  // Load AEO gap themes
  const gapFile = readGapFile(siteId);
  const themes = gapFile?.themes ?? [];

  if (themes.length === 0) {
    console.log(chalk.yellow(`  No AEO gap themes found. Run \`npm run aeo-monitor\` first.`));
    return;
  }

  console.log(chalk.bold(`\nHydrating ${site.displayName} queues...\n`));
  console.log(chalk.dim(`  Loaded ${themes.length} AEO gap themes\n`));

  let scopedThemes = themes;
  if (!filterCluster) {
    const skipped = scopedThemes.filter((t) => pausedReason(t.clusterId));
    scopedThemes = scopedThemes.filter((t) => !pausedReason(t.clusterId));
    if (skipped.length) {
      const ids = [...new Set(skipped.map((t) => t.clusterId))].join(', ');
      console.log(chalk.dim(`  Skipping ${skipped.length} theme(s) on paused clusters (${ids}). Pass --cluster <id> to hydrate a paused cluster.\n`));
    }
  } else {
    const paused = pausedReason(filterCluster);
    if (paused) {
      console.log(chalk.yellow(`  Cluster "${filterCluster}" is paused — hydrating anyway because --cluster was explicit.`));
      console.log(chalk.dim(`  ${paused}\n`));
    }
  }

  // Filter themes to the specified cluster if --cluster is set
  const filteredThemes = filterCluster
    ? scopedThemes.filter(t => t.clusterId === filterCluster)
    : scopedThemes;

  if (filterCluster && filteredThemes.length === 0) {
    console.log(chalk.yellow(`  No gap themes anchored to cluster "${filterCluster}".`));
    return;
  }

  if (filterCluster) {
    console.log(chalk.dim(`  Filtered to --cluster ${filterCluster}: ${filteredThemes.length} theme(s)\n`));
  }

  // Stage 1: Expand each theme into article targets
  console.log(chalk.cyan('  Stage 1: Theme Expansion\n'));
  let allTargets: ArticleTarget[] = [];

  const expansions = await mapLimit(filteredThemes, 4, async (theme) => {
    console.log(chalk.dim(`    Expanding "${theme.label}" (${theme.queries.length} queries, ${theme.priority})...`));
    const targets = await expandTheme(theme, contentTypeNames);
    console.log(chalk.dim(`    -> ${theme.label}: ${targets.length} article target(s)`));
    return targets;
  });
  for (const targets of expansions) allTargets.push(...targets);

  console.log(chalk.dim(`  Total after expansion: ${allTargets.length} targets\n`));

  if (allTargets.length === 0) {
    console.log(chalk.yellow('  No article targets survived expansion.'));
    return;
  }

  // Stage 2: Coverage check
  console.log(chalk.cyan('  Stage 2: Coverage Check\n'));
  const survivors = await checkCoverage(allTargets, siteId, site.domain);

  console.log(chalk.dim(`\n  After coverage check: ${survivors.length}/${allTargets.length} targets\n`));

  if (survivors.length === 0) {
    console.log(chalk.yellow('  No new targets — all overlap with existing content.'));
    return;
  }

  console.log(chalk.cyan('  Stage 3: Keyword scoring (Labs volume / KD / intent)\n'));
  const scored = await scoreHydrateTargets(survivors);
  let ranked = scored.targets;
  if (scored.scored) {
    ranked = [...ranked].sort(
      (a, b) => (b.keywordScore?.opportunity ?? 0) - (a.keywordScore?.opportunity ?? 0),
    );
    for (const t of ranked.slice(0, 8)) {
      const p = t.keywordScore?.primary;
      const tag = p
        ? `vol ${p.searchVolume ?? '—'}  kd ${p.difficulty ?? '—'}  ${p.intent ?? '?'}`
        : 'unscored';
      console.log(chalk.dim(`    ${tag.padEnd(36)} ${t.questions}`));
    }
    if (ranked.length > 8) console.log(chalk.dim(`    … +${ranked.length - 8} more`));
    console.log();
  }

  console.log(chalk.cyan('  Stage 4: SERP-overlap clustering\n'));
  const clustered = clusterBySerpOverlap(ranked);
  if (clustered.clusters.length) {
    for (const c of clustered.clusters) {
      console.log(
        chalk.dim(
          `    Merged ${c.dropped.length + 1} targets → "${c.keeper.questions}" (shared SERP)`,
        ),
      );
    }
    console.log();
  }
  const survivorsFinal = clustered.kept;
  console.log(chalk.dim(`  After clustering: ${survivorsFinal.length}/${ranked.length} targets\n`));

  // Mode-specific handling
  let toWrite: ArticleTarget[] = [];

  if (dryRun) {
    dryRunPreview(survivorsFinal);
  } else if (interactive) {
    toWrite = await interactiveSelect(survivorsFinal, 0.4);
  } else {
    toWrite = survivorsFinal;
  }

  // Write to queues — entries go to their cluster's queue directory
  if (!dryRun) {
    const byCluster = new Map<string, number>();
    for (const target of toWrite) {
      const queueDir = target.clusterId || '_standalone';
      if (!filterCluster && pausedReason(queueDir)) continue;
      addToQueue(siteId, queueDir, {
        keywords: target.keywords,
        questions: target.questions,
        contentType: target.contentType,
        clusterRole: target.clusterRole,
        clusterId: target.clusterId,
        aeoIntel: target.aeoIntel,
        keywordScore: target.keywordScore,
        mergedFrom: target.mergedFrom,
      });
      byCluster.set(queueDir, (byCluster.get(queueDir) ?? 0) + 1);
    }

    // Summary
    console.log('\n' + chalk.bold('Summary'));
    console.log('-'.repeat(50));
    for (const [cluster, count] of byCluster) {
      console.log(`  ${cluster.padEnd(35)} ${chalk.green(`+${count}`)}`);
    }
    console.log('-'.repeat(50));
    console.log(`  Total: ${chalk.green(`+${toWrite.length}`)} entries\n`);
  }
}

// ---------------------------------------------------------------------------
// Entry Point
// ---------------------------------------------------------------------------

async function main() {
  const siteArg = typeof args.site === 'string' ? args.site : undefined;
  const clusterArg = typeof args.cluster === 'string' ? args.cluster : undefined;
  const sites = siteArg ? [siteArg] : listSites();

  for (const siteId of sites) {
    await hydrateSite(siteId, clusterArg);
  }
}

main().catch(err => {
  console.error(chalk.red(`Fatal: ${err.message}`));
  process.exit(1);
});
