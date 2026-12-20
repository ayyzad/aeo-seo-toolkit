/**
 * Attach DataForSEO volume/KD/intent to hydrate targets.
 * Fail-open: if Labs is unconfigured or a call fails, targets pass through unscored.
 */

import chalk from 'chalk';
import { getKeywordOverview, isDataForSeoConfigured } from '../../shared/lib/dataforseo.js';
import {
  collectTargetPhrases,
  scoreTargetKeywords,
  type KeywordMetrics,
} from '../../shared/keyword-intel/metrics.js';
import type { ArticleTarget } from './types.js';

export async function scoreHydrateTargets(
  targets: ArticleTarget[],
  opts: { force?: boolean; verbose?: boolean } = {},
): Promise<{ targets: ArticleTarget[]; cost: number; scored: boolean }> {
  if (targets.length === 0) return { targets, cost: 0, scored: false };
  if (!isDataForSeoConfigured()) {
    console.log(chalk.dim('    FIRECRAWL_API_KEY not set — skipping DataForSEO keyword volume/KD scoring'));
    return { targets, cost: 0, scored: false };
  }

  const phrases = [...new Set(targets.flatMap((t) => collectTargetPhrases(t.keywords, t.questions)))];
  try {
    let hit = false;
    const { items, cost } = await getKeywordOverview(phrases, {
      force: opts.force,
      verbose: opts.verbose,
      onCacheHit: () => {
        hit = true;
      },
    });
    if (opts.verbose || !hit) {
      console.log(
        chalk.dim(
          `    Keyword overview: ${items.length} phrases · ${hit ? 'cache' : `${cost} Firecrawl credits`}`,
        ),
      );
    }
    const byKw = new Map<string, KeywordMetrics>();
    for (const it of items) {
      if (!it.keyword) continue;
      byKw.set(it.keyword.toLowerCase(), it);
    }
    const scored = targets.map((t) => {
      const metrics: KeywordMetrics[] = collectTargetPhrases(t.keywords, t.questions).map((p) => {
        const hitRow = byKw.get(p.toLowerCase());
        return (
          hitRow ?? {
            keyword: p,
            searchVolume: null,
            difficulty: null,
            intent: null,
            cpc: null,
          }
        );
      });
      return { ...t, keywordScore: scoreTargetKeywords(metrics) };
    });
    return { targets: scored, cost: hit ? 0 : cost, scored: true };
  } catch (err: any) {
    console.log(chalk.yellow(`    Labs overview failed (${String(err?.message).slice(0, 120)}) — continuing unscored`));
    return { targets, cost: 0, scored: false };
  }
}
