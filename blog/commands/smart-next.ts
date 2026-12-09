#!/usr/bin/env tsx
/**
 * Smart Queue Picker
 *
 * Two modes:
 *   Execution mode (--cluster <id>): scores only within that cluster's queue.
 *     Items scored by AEO gap urgency + GSC demand.
 *
 *   Discovery mode (--discovery): scores across ALL cluster queues to suggest
 *     which cluster to work on next. Picks the single best item across clusters.
 *
 *   Default (no flags): runs execution mode on _standalone queue.
 *
 * Usage:
 *   npm run smart-next -- --cluster <cluster-id>
 *   npm run smart-next -- --discovery
 *   npm run smart-next -- --cluster <id> --pick-only
 *   npm run smart-next -- --dry-run
 */

import chalk from 'chalk';
import { generateSlug } from '../../shared/lib/slug.js';
import { readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { listQueue, listDone, completeNext, completeEntry } from '../../shared/lib/queue.js';
import { runPipeline } from '../pipeline/runner.js';
import { getArticle } from '../../shared/db.js';
import { querySearchAnalytics } from '../../shared/lib/gsc.js';
import { pausedReason } from '../../shared/lib/cluster-registry.js';
import { gscSiteUrl as siteGscUrl } from '../../shared/sites/analytics.js';
import type { AeoIntel } from '../../shared/pipeline/types.js';
import type { QueueEntry } from '../../shared/lib/queue.js';

// ---------------------------------------------------------------------------
// CLI Args
// ---------------------------------------------------------------------------

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    cluster: { type: 'string' },
    discovery: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'pick-only': { type: 'boolean', default: false },
    verbose: { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || 'example-site';
const clusterId = args.cluster as string | undefined;
const discovery = (args.discovery ?? false) as boolean;
const dryRun = (args['dry-run'] ?? false) as boolean;
const pickOnly = (args['pick-only'] ?? false) as boolean;
const verbose = (args.verbose ?? false) as boolean;
const force = (args.force ?? false) as boolean;

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

interface ScoredCandidate {
  clusterId: string;
  entry: QueueEntry;
  score: number;
  reasons: string[];
}

async function getGscQueries(siteUrl: string): Promise<Map<string, number>> {
  const endDate = new Date();
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - 28);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);

  try {
    const rows = await querySearchAnalytics({
      siteUrl,
      startDate: fmt(startDate),
      endDate: fmt(endDate),
      dimensions: ['query'],
      rowLimit: 500,
    });

    const map = new Map<string, number>();
    for (const row of rows) {
      map.set(row.keys[0].toLowerCase(), row.impressions);
    }
    return map;
  } catch {
    return new Map();
  }
}

function keywordOverlap(entryKeywords: string, gscQueries: Map<string, number>): number {
  const words = entryKeywords.toLowerCase().split(/[,;]+/).map((w) => w.trim()).filter(Boolean);
  let totalImpressions = 0;

  for (const word of words) {
    for (const [query, impressions] of gscQueries) {
      if (query.includes(word) || word.includes(query)) {
        totalImpressions += impressions;
      }
    }
  }

  return totalImpressions;
}

function daysSince(dateStr: string): number {
  return Math.max(0, Math.ceil((Date.now() - new Date(dateStr).getTime()) / 86400000));
}

/**
 * List all cluster queue directory names for a site.
 */
function listClusterQueueDirs(targetSiteId: string): string[] {
  const queuesDir = resolve(getSiteDir(targetSiteId), 'queues');
  if (!existsSync(queuesDir)) return [];

  return readdirSync(queuesDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name);
}

/**
 * Execution mode: score items within a single cluster's queue.
 */
async function scoreClusterCandidates(
  site: ReturnType<typeof getSite>,
  targetClusterId: string,
  gscQueries: Map<string, number>,
): Promise<ScoredCandidate[]> {
  const queue = listQueue(siteId, targetClusterId);
  if (queue.length === 0) return [];

  const done = listDone(siteId, targetClusterId);
  const candidates: ScoredCandidate[] = [];

  // Recency: days since last published article in this cluster
  let daysSinceLastPublish = 365;
  if (done.length > 0) {
    const lastCompleted = done[done.length - 1];
    if (lastCompleted.completedAt) {
      daysSinceLastPublish = daysSince(lastCompleted.completedAt as string);
    }
  }

  // Score each item (first 5 to keep it fast). Hubs are never queued work:
  // they are produced deliberately with `produce --hub` so they can't
  // overwrite a cluster's hubSlug/pillarPost by accident.
  const toScore = queue.slice(0, 5).filter((entry) => {
    if (entry.clusterRole === 'hub') {
      console.log(chalk.yellow(`  Skipping queued hub entry in ${targetClusterId} — produce hubs with: npm run produce -- --cluster ${targetClusterId} --hub`));
      return false;
    }
    return true;
  });

  for (const entry of toScore) {
    let score = 0;
    const reasons: string[] = [];

    const role = (entry.clusterRole as string) || 'spoke';

    // AEO priority: items with writingGuidance get a big boost
    const aeoIntel = entry.aeoIntel as AeoIntel | undefined;
    if (aeoIntel?.writingGuidance) {
      score += 40;
      reasons.push(`+40 AEO gap: "${aeoIntel.gapTheme}"`);
    }

    // GSC demand: keywords matching high-impression queries
    const keywords = (entry.keywords as string) || '';
    if (keywords && gscQueries.size > 0) {
      const impressions = keywordOverlap(keywords, gscQueries);
      if (impressions > 0) {
        const demandScore = Math.min(30, Math.round(Math.log2(impressions + 1) * 3));
        score += demandScore;
        reasons.push(`+${demandScore} GSC demand (${impressions} related impressions)`);
      }
    }

    // Labs opportunity attached at hydrate time (volume vs KD). Missing on
    // older queue rows — those just skip this term.
    const ks = entry.keywordScore as { opportunity?: number; primary?: { searchVolume?: number | null; difficulty?: number | null } } | undefined;
    if (ks && typeof ks.opportunity === 'number' && ks.opportunity > 0) {
      const pts = Math.round(ks.opportunity * 25);
      score += pts;
      const p = ks.primary;
      const detail = p
        ? `vol ${p.searchVolume ?? '—'} kd ${p.difficulty ?? '—'}`
        : ks.opportunity.toFixed(2);
      reasons.push(`+${pts} keyword opportunity (${detail})`);
    }

    // Recency within this cluster
    const recencyScore = Math.min(20, Math.round(daysSinceLastPublish / 3));
    score += recencyScore;
    reasons.push(`+${recencyScore} recency (${daysSinceLastPublish}d since last in ${targetClusterId})`);

    // Queue depth tiebreaker
    const depthScore = Math.min(10, queue.length);
    score += depthScore;
    reasons.push(`+${depthScore} queue depth (${queue.length} items)`);

    candidates.push({ clusterId: targetClusterId, entry, score, reasons });
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

/**
 * Discovery mode: score across ALL cluster queues.
 * Returns the single best candidate from each cluster, then sorts globally.
 */
async function scoreAllClusters(
  site: ReturnType<typeof getSite>,
  gscQueries: Map<string, number>,
): Promise<ScoredCandidate[]> {
  const clusterDirs = listClusterQueueDirs(siteId);
  const allCandidates: ScoredCandidate[] = [];

  for (const dir of clusterDirs) {
    const paused = pausedReason(dir);
    if (paused && !force) {
      console.log(chalk.dim(`  Skipping paused cluster ${dir}`));
      continue;
    }
    const clusterCandidates = await scoreClusterCandidates(site, dir, gscQueries);
    if (clusterCandidates.length > 0) {
      // Take only the top candidate per cluster for discovery view
      allCandidates.push(clusterCandidates[0]);
    }
  }

  allCandidates.sort((a, b) => b.score - a.score);
  return allCandidates;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const site = getSite(siteId);

  const mode = discovery ? 'discovery' : 'execution';
  const targetCluster = clusterId || '_standalone';

  console.log(chalk.bold(`\nSmart Queue Picker -- ${site.displayName}`));
  console.log(chalk.dim(`  Mode: ${mode}${!discovery ? `, cluster: ${targetCluster}` : ''}\n`));

  if (!discovery) {
    const paused = pausedReason(targetCluster);
    if (paused && !force) {
      console.error(chalk.red(`Cluster "${targetCluster}" is paused — live SERP is not winnable.`));
      console.error(chalk.dim(`  ${paused}`));
      console.error(chalk.dim('  Override with --force, or pick a live cluster.'));
      process.exit(1);
    }
    if (paused && force) {
      console.log(chalk.yellow(`  --force: picking from paused cluster "${targetCluster}"`));
      console.log(chalk.dim(`  ${paused}\n`));
    }
  }

  // Load GSC data if available
  const gscSiteUrl = siteGscUrl(site);
  let gscQueries = new Map<string, number>();
  if (gscSiteUrl) {
    console.log(chalk.dim('Fetching GSC query data (28d)...'));
    gscQueries = await getGscQueries(gscSiteUrl);
    if (gscQueries.size > 0) {
      console.log(chalk.dim(`  ${gscQueries.size} queries loaded\n`));
    } else {
      console.log(chalk.dim('  No GSC data available, skipping demand signal\n'));
    }
  } else {
    console.log(chalk.dim('GSC site URL not configured, skipping demand signal\n'));
  }

  // Score candidates based on mode
  let candidates: ScoredCandidate[];

  if (discovery) {
    candidates = await scoreAllClusters(site, gscQueries);
  } else {
    candidates = await scoreClusterCandidates(site, targetCluster, gscQueries);
  }

  if (candidates.length === 0) {
    const queueLabel = discovery ? 'All cluster queues' : `Queue "${targetCluster}"`;
    console.log(chalk.yellow(`${queueLabel} empty. Nothing to run.`));
    return;
  }

  // Show top 5
  console.log(chalk.bold('Top candidates:\n'));
  const top = candidates.slice(0, 5);
  for (let i = 0; i < top.length; i++) {
    const c = top[i];
    const keywords = (c.entry.keywords as string) || '(no keywords)';
    const contentType = (c.entry.contentType as string) || '?';
    const role = (c.entry.clusterRole as string) || 'spoke';
    const marker = i === 0 ? chalk.green('>>>') : '   ';
    console.log(`${marker} ${chalk.bold(`[${c.clusterId}]`)} ${chalk.dim(`(${contentType}, ${role})`)} ${keywords}`);
    console.log(`     Score: ${chalk.cyan(String(c.score))}`);
    for (const r of c.reasons) {
      console.log(chalk.dim(`     ${r}`));
    }
    console.log('');
  }

  const winner = candidates[0];
  const winnerKeywords = (winner.entry.keywords as string) || '?';
  const winnerType = (winner.entry.contentType as string) || '?';
  const winnerRole = (winner.entry.clusterRole as string) || 'standalone';

  console.log(chalk.bold(`Selected: [${winner.clusterId}] "${winnerKeywords}"`));
  console.log(chalk.dim(`  Type: ${winnerType}, Role: ${winnerRole}, Score: ${winner.score}\n`));

  if (pickOnly) {
    console.log(chalk.yellow('--pick-only mode. Not running pipeline.'));
    return;
  }

  // Run the pipeline
  console.log(chalk.bold('Running pipeline...\n'));

  const runId = await runPipeline({
    site: siteId,
    type: winnerType,
    keywords: winner.entry.keywords as string | undefined,
    questions: winner.entry.questions as string | undefined,
    brands: (winner.entry.brands as string[] | undefined)?.map((s) => s.trim()),
    topics: winner.entry.topics as string | undefined,
    author: site.defaultAuthor || 'Unknown',
    dryRun,
    verbose,
    aeoIntel: winner.entry.aeoIntel as AeoIntel | undefined,
    clusterId: winner.clusterId === '_standalone' ? undefined : winner.clusterId,
    clusterRole: winnerRole,
  });

  const article = getArticle(siteId, runId);
  if (dryRun) {
    // Nothing was published — the entry stays queued instead of being "done" with no doc.
    console.log(chalk.yellow(`\nDry run — "${winnerKeywords}" left in the ${winner.clusterId} queue (run #${runId} recorded).\n`));
    return;
  }
  const moved = completeEntry(siteId, winner.clusterId, winner.entry, runId, article.sanityDocId, {
    pick: {
      mode: candidates.some((c) => c.clusterId !== winner.clusterId) ? 'discovery' : 'execution',
      score: winner.score,
      reasons: winner.reasons,
      runnersUp: candidates.slice(1, 3).map((c) => ({
        clusterId: c.clusterId,
        keywords: String(c.entry.keywords ?? ''),
        score: c.score,
      })),
    },
    slug: article.brief?.title ? generateSlug(article.brief.title) : undefined,
  });
  if (!moved) console.log(chalk.yellow('  Could not find the produced entry in the queue to mark done — check queue.json'));
  const waiting = !article.sanityDocId;
  console.log(
    chalk.green(
      `\n${waiting ? 'Drafted, and waiting in the drafts folder for the rewrite' : 'Done'}. Moved to done. ${listQueue(siteId, winner.clusterId).length} item(s) remaining in ${winner.clusterId} queue.\n`,
    ),
  );
}

main().catch((err) => {
  console.error(chalk.red(err.message));
  if (verbose) console.error(err.stack);
  process.exit(1);
});
