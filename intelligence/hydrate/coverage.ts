import chalk from 'chalk';
import { searchGoogle } from '../../shared/lib/serper.js';
import { listQueue, listDone } from '../../shared/lib/queue.js';
import { getCachedSerp, setCachedSerp } from '../../shared/db.js';
import { mapLimit } from '../../shared/lib/concurrency.js';
import { deduplicateCandidates } from './dedup.js';
import { DEFAULT_CONFIG } from './types.js';
import type { ArticleTarget } from './types.js';
import { hostsFromUrls } from './cluster-serp.js';

/**
 * Stage 2: Coverage Check
 *
 * Drops article targets that overlap with existing content:
 * 1. Dedup against existing queue + done items (Jaccard + TF-IDF)
 * 2. Serper check — if site already appears in top 10 for the query, drop it
 */
export async function checkCoverage(
  targets: ArticleTarget[],
  siteId: string,
  siteDomain: string,
): Promise<ArticleTarget[]> {
  if (targets.length === 0) return [];

  // Collect all existing questions across relevant cluster queues for dedup
  const allClusterIds = [...new Set(targets.map(t => t.clusterId))];
  const existingQuestions: string[] = [];
  for (const clusterId of allClusterIds) {
    const queue = listQueue(siteId, clusterId);
    const done = listDone(siteId, clusterId);
    existingQuestions.push(
      ...queue.map(e => String(e.questions ?? '')).filter(Boolean),
      ...done.map(e => String(e.questions ?? '')).filter(Boolean),
    );
  }

  // Also check _standalone for cross-cluster dedup
  const standaloneQueue = listQueue(siteId, '_standalone');
  const standaloneDone = listDone(siteId, '_standalone');
  existingQuestions.push(
    ...standaloneQueue.map(e => String(e.questions ?? '')).filter(Boolean),
    ...standaloneDone.map(e => String(e.questions ?? '')).filter(Boolean),
  );

  // Check 1: Dedup against existing content
  const afterDedup = deduplicateCandidates(targets, existingQuestions, DEFAULT_CONFIG);

  if (afterDedup.length < targets.length) {
    const dropped = targets.length - afterDedup.length;
    console.log(chalk.dim(`    Dedup dropped ${dropped} target(s) (too similar to existing content)`));
  }

  // Check 2: Serper overlap — cached 24h + bounded concurrency; fail open on error
  const checked = await mapLimit(afterDedup, 4, async (target) => {
    try {
      let serp = getCachedSerp(siteId, target.questions);
      if (!serp) {
        serp = await searchGoogle(target.questions);
        setCachedSerp(siteId, target.questions, serp);
      }
      const siteAppears = serp.organic.some((r: any) => r.url.includes(siteDomain));
      if (siteAppears) {
        console.log(chalk.dim(`    Serper overlap: "${target.questions}" — site already ranks, skipping`));
        return null;
      }
      const serpHosts = hostsFromUrls((serp.organic ?? []).map((r: { url: string }) => r.url));
      return { ...target, serpHosts };
    } catch {
      // If Serper fails, keep the target (fail open)
    }
    return target;
  });
  const survivors = checked.filter((t): t is ArticleTarget => t !== null);

  return survivors;
}
