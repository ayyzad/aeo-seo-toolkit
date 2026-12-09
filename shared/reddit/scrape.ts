import chalk from 'chalk';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runActorAndGetItems } from '../lib/apify.js';
import { getSiteDir } from '../sites/registry.js';
import {
  buildRedditRollup,
  buildRedditSignals,
  isRelevantRedditItem,
  normalizeRedditItem,
} from './normalize.js';
import type { RedditIntelConfig, RedditItem, RedditSnapshot } from './types.js';

const DEFAULT_CONFIG: RedditIntelConfig = {
  actor: 'trudax/reddit-scraper-lite',
  maxItemsPerSearch: 25,
  brandTerms: [],
  competitorTerms: [],
  painPointQueries: [],
  subreddits: [],
  subredditMaxItems: 15,
  searchMode: 'subreddit-restricted',
  maxSearchSubs: 8,
};

export function loadRedditConfig(siteId: string): RedditIntelConfig {
  const path = resolve(getSiteDir(siteId), 'reddit-intel.json');
  if (!existsSync(path)) throw new Error(`Missing Reddit configuration for ${siteId}: ${path}`);
  const raw = JSON.parse(readFileSync(path, 'utf-8')) as Partial<RedditIntelConfig>;
  return { ...DEFAULT_CONFIG, ...raw };
}

/**
 * Build actor input for trudax/reddit-scraper-lite style actors.
 * - subreddits: hot/new feeds on curated subs
 * - searches: either global (legacy) or restrict_sr=1 URLs inside shortlisted subs
 */
export function buildRedditActorInput(
  config: RedditIntelConfig,
  mode: 'searches' | 'subreddits',
  queriesOrSubs: string[],
): Record<string, unknown> {
  if (mode === 'subreddits') {
    return {
      startUrls: queriesOrSubs.map((sub) => ({
        url: `https://www.reddit.com/r/${sub.replace(/^r\//, '')}/`,
      })),
      maxItems: config.subredditMaxItems ?? 15,
      skipComments: true,
      skipCommunity: true,
      sort: config.subredditSort || 'hot',
    };
  }

  const searchMode = config.searchMode ?? 'subreddit-restricted';
  if (searchMode === 'global' || !config.subreddits?.length) {
    return {
      searches: queriesOrSubs,
      maxItems: config.maxItemsPerSearch,
      skipComments: false,
      searchPosts: true,
      searchComments: true,
      searchCommunities: false,
    };
  }

  // Subreddit-restricted: one search URL per (query × sub) for a capped sub list
  const allSubs = config.subreddits.map((s) => s.replace(/^r\//, ''));
  const subs = allSubs.slice(0, config.maxSearchSubs ?? 8);
  if (subs.length < allSubs.length) {
    console.log(chalk.yellow(`  reddit: maxSearchSubs=${subs.length} drops ${allSubs.slice(subs.length).join(', ')} — raise maxSearchSubs in reddit-intel.json to include them`));
  }
  const startUrls: Array<{ url: string }> = [];
  for (const q of queriesOrSubs) {
    for (const sub of subs) {
      startUrls.push({
        url:
          `https://www.reddit.com/r/${encodeURIComponent(sub)}/search/` +
          `?q=${encodeURIComponent(q)}&restrict_sr=1&sort=relevance&t=year`,
      });
    }
  }

  return {
    startUrls,
    // maxItems caps the whole run, not each start URL — scale it by URL count.
    maxItems: config.maxItemsPerSearch * Math.max(1, startUrls.length),
    skipComments: false,
    skipCommunity: true,
  };
}

export async function scrapeRedditIntel(opts: {
  siteId: string;
  /** skip subreddit hot feeds */
  searchesOnly?: boolean;
  verbose?: boolean;
  /** Bypass the intel cache */
  force?: boolean;
}): Promise<RedditSnapshot> {
  const config = loadRedditConfig(opts.siteId);
  const items: RedditItem[] = [];
  const seen = new Set<string>();
  let searchesRun = 0;
  let droppedNoise = 0;

  const addItems = (rawItems: Record<string, unknown>[], source: string) => {
    for (const raw of rawItems) {
      const item = normalizeRedditItem(raw, source, config);
      if (!item || seen.has(item.id)) continue;
      // Drop off-topic scraper noise (a brand term used as an ordinary word)
      if (!isRelevantRedditItem(item, config.categoryMarkers)) {
        droppedNoise++;
        continue;
      }
      seen.add(item.id);
      items.push(item);
    }
  };

  // 1) Brand + competitor search queries; pain-point queries run as their own
  // chunks labelled `pain:` so the signal extractor can recognise them.
  const brandQueries = config.brandTerms.map((t) => `"${t}"`);
  const competitorQueries = config.competitorTerms;
  const labelled: Array<{ q: string; kind: 'search' | 'pain' }> = [
    ...brandQueries.map((q) => ({ q, kind: 'search' as const })),
    ...competitorQueries.map((q) => ({ q, kind: 'search' as const })),
    ...config.painPointQueries.map((q) => ({ q, kind: 'pain' as const })),
  ];

  // Chunk so each actor run stays under ~40 start URLs (queries × subreddits).
  const subCount = Math.max(1, Math.min(config.subreddits?.length ?? 1, config.maxSearchSubs ?? 8));
  const chunkSize = Math.max(1, Math.min(5, Math.floor(40 / subCount)));
  const chunks: Array<{ queries: string[]; kind: 'search' | 'pain' }> = [];
  for (const kind of ['search', 'pain'] as const) {
    const qs = labelled.filter((l) => l.kind === kind).map((l) => l.q);
    for (let i = 0; i < qs.length; i += chunkSize) chunks.push({ queries: qs.slice(i, i + chunkSize), kind });
  }
  for (const { queries: chunk, kind } of chunks) {
    const source = `${kind}:${chunk.join('|')}`;
    if (opts.verbose) console.log(chalk.dim(`  Reddit search: ${chunk.join(', ')}`));
    try {
      const input = buildRedditActorInput(config, 'searches', chunk);
      const { items: raw } = await runActorAndGetItems<Record<string, unknown>>(
        config.actor,
        input,
        {
          itemLimit: config.maxItemsPerSearch * chunk.length,
          timeoutMs: 8 * 60 * 1000,
          force: opts.force,
          verbose: opts.verbose,
        },
      );
      addItems(raw, source);
      searchesRun++;
    } catch (err: any) {
      if (opts.verbose) {
        console.log(chalk.yellow(`    search failed: ${err.message?.slice(0, 120)}`));
      }
    }
  }

  // 2) Subreddit hot feeds
  if (!opts.searchesOnly && config.subreddits.length) {
    if (opts.verbose) {
      console.log(chalk.dim(`  Subreddits: ${config.subreddits.join(', ')}`));
    }
    try {
      const input = buildRedditActorInput(config, 'subreddits', config.subreddits);
      const { items: raw } = await runActorAndGetItems<Record<string, unknown>>(
        config.actor,
        input,
        {
          itemLimit: (config.subredditMaxItems ?? 15) * config.subreddits.length,
          timeoutMs: 8 * 60 * 1000,
          force: opts.force,
          verbose: opts.verbose,
        },
      );
      addItems(raw, 'subreddit-hot');
      searchesRun++;
    } catch (err: any) {
      if (opts.verbose) {
        console.log(chalk.yellow(`    subreddit scrape failed: ${err.message?.slice(0, 120)}`));
      }
    }
  }

  if (opts.verbose && droppedNoise > 0) {
    console.log(chalk.dim(`  Dropped ${droppedNoise} off-topic items (no brand/competitor/category signal)`));
  }

  const signals = buildRedditSignals(items);
  const rollup = buildRedditRollup(items, signals);

  return {
    meta: {
      siteId: opts.siteId,
      generatedAt: new Date().toISOString(),
      source: 'apify',
      schemaVersion: 1,
      searchesRun,
      itemsCollected: items.length,
    },
    items,
    signals,
    rollup,
  };
}
