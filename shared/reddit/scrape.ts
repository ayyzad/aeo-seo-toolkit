import chalk from 'chalk';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { alexandriaOne, type AlexandriaCall } from '../lib/alexandria.js';
import { getSiteDir } from '../sites/registry.js';
import {
  buildRedditRollup,
  buildRedditSignals,
  isRelevantRedditItem,
  normalizeRedditItem,
} from './normalize.js';
import type { RedditIntelConfig, RedditItem, RedditSnapshot } from './types.js';

const DEFAULT_CONFIG: RedditIntelConfig = {
  maxItemsPerSearch: 25,
  brandTerms: [],
  competitorTerms: [],
  painPointQueries: [],
  subreddits: [],
  subredditMaxItems: 15,
  searchMode: 'subreddit-restricted',
  maxSearchSubs: 8,
  maxCommentThreads: 5,
};

const SUBREDDIT_SORTS = new Set(['best', 'hot', 'new', 'top', 'rising']);

export function loadRedditConfig(siteId: string): RedditIntelConfig {
  const path = resolve(getSiteDir(siteId), 'reddit-intel.json');
  if (!existsSync(path)) throw new Error(`Missing Reddit configuration for ${siteId}: ${path}`);
  const raw = JSON.parse(readFileSync(path, 'utf-8')) as Partial<RedditIntelConfig>;
  return { ...DEFAULT_CONFIG, ...raw };
}

const bareSub = (s: string) => s.replace(/^\/?r\//, '');

/**
 * ScrapeCreators calls (through Firecrawl Alexandria, 1 credit each) for one batch of queries or subreddits.
 * - subreddits: one reddit/subreddit-posts feed per curated sub (hot by default)
 * - searches: one reddit/search-posts per query (global), plus a comment search, or one per
 *   (query × sub) with Reddit's `subreddit:` operator for subreddit-restricted mode (past year, relevance)
 */
export function buildRedditActorInput(
  config: RedditIntelConfig,
  mode: 'searches' | 'subreddits',
  queriesOrSubs: string[],
): AlexandriaCall[] {
  if (mode === 'subreddits') {
    const sort = config.subredditSort && SUBREDDIT_SORTS.has(config.subredditSort) ? config.subredditSort : 'hot';
    return queriesOrSubs.map((sub) => ({
      provider: 'scrapecreators',
      capability: 'reddit/subreddit-posts',
      options: { subreddit: bareSub(sub), sort, trim: true },
    }));
  }

  const searchMode = config.searchMode ?? 'subreddit-restricted';
  if (searchMode === 'global' || !config.subreddits?.length) {
    return queriesOrSubs.flatMap((query) => [
      { provider: 'scrapecreators', capability: 'reddit/search-posts', options: { query, sort: 'relevance' } },
      { provider: 'scrapecreators', capability: 'reddit/search-posts', options: { query, filter: 'comments', sort: 'relevance' } },
    ]);
  }

  // Subreddit-restricted: one search per (query × sub) for a capped sub list
  const allSubs = config.subreddits.map(bareSub);
  const subs = allSubs.slice(0, config.maxSearchSubs ?? 8);
  if (subs.length < allSubs.length) {
    console.log(chalk.yellow(`  reddit: maxSearchSubs=${subs.length} drops ${allSubs.slice(subs.length).join(', ')} — raise maxSearchSubs in reddit-intel.json to include them`));
  }
  const calls: AlexandriaCall[] = [];
  for (const q of queriesOrSubs) {
    for (const sub of subs) {
      calls.push({
        provider: 'scrapecreators',
        capability: 'reddit/search-posts',
        options: { query: `subreddit:${sub} ${q}`, sort: 'relevance', timeframe: 'year' },
      });
    }
  }
  return calls;
}

/** The labelled search batches a run makes (brand + competitor queries, then pain-point queries). */
function searchBatches(config: RedditIntelConfig): Array<{ queries: string[]; kind: 'search' | 'pain' }> {
  const search = [...config.brandTerms.map((t) => `"${t}"`), ...config.competitorTerms];
  return [
    { queries: search, kind: 'search' as const },
    { queries: config.painPointQueries, kind: 'pain' as const },
  ].filter((b) => b.queries.length);
}

/**
 * Every call a run makes before comment threads, plus the most comment-thread calls it can add.
 * The command prints creditsFor/estimateCredits over this.
 */
export function planRedditCalls(
  config: RedditIntelConfig,
  opts: { searchesOnly?: boolean } = {},
): { calls: AlexandriaCall[]; maxCommentThreads: number } {
  const calls = searchBatches(config).flatMap((b) => buildRedditActorInput(config, 'searches', b.queries));
  if (!opts.searchesOnly && config.subreddits.length) {
    calls.push(...buildRedditActorInput(config, 'subreddits', config.subreddits));
  }
  return { calls, maxCommentThreads: Math.max(0, config.maxCommentThreads ?? 5) };
}

type Row = Record<string, any>;

function isoFromUnix(v: unknown): string | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? new Date(v * (v < 1e12 ? 1000 : 1)).toISOString() : undefined;
}

/** Thread URL: the post's `url` is the link target for link posts, so prefer permalink / the comments path. */
function threadUrl(row: Row): string | undefined {
  if (typeof row.permalink === 'string' && row.permalink) {
    return row.permalink.startsWith('http') ? row.permalink : `https://www.reddit.com${row.permalink}`;
  }
  if (typeof row.url === 'string' && /reddit\.com\/r\/[^/]+\/comments\//.test(row.url)) return row.url;
  if (row.subreddit && row.id) return `https://www.reddit.com/r/${row.subreddit}/comments/${row.id}/`;
  return typeof row.url === 'string' ? row.url : undefined;
}

/** ScrapeCreators post row → the row shape normalizeRedditItem reads. */
export function fromScrapeCreatorsPost(row: Row): Row {
  return {
    id: row?.id ?? row?.name,
    title: row?.title,
    body: row?.selftext ?? '',
    url: threadUrl(row ?? {}),
    subreddit: row?.subreddit,
    author: row?.author,
    score: row?.score ?? row?.ups ?? 0,
    numComments: row?.num_comments ?? 0,
    createdAt: isoFromUnix(row?.created_utc ?? row?.created),
    dataType: 'post',
  };
}

/** ScrapeCreators comment row → normalizeRedditItem's row shape. Comments carry no subreddit: take the post's. */
export function fromScrapeCreatorsComment(row: Row, subreddit?: string): Row {
  const sub = row?.subreddit ?? subreddit;
  return {
    id: row?.id ?? row?.name,
    body: row?.body ?? '',
    url: row?.url ?? (row?.permalink ? `https://www.reddit.com${row.permalink}` : undefined),
    subreddit: sub,
    author: row?.author,
    score: row?.score ?? row?.ups ?? 0,
    // A comment's reply count is not in the contract: 0.
    numComments: 0,
    createdAt: row?.created_at_iso ?? isoFromUnix(row?.created_utc),
    parentId: row?.parent_id,
    dataType: 'comment',
  };
}

/** post-comments rows, replies included (replies.items), flattened. */
function flattenComments(rows: unknown, out: Row[] = [], cap = 50): Row[] {
  if (!Array.isArray(rows)) return out;
  for (const c of rows) {
    if (out.length >= cap) break;
    if (c && typeof c === 'object') {
      out.push(c as Row);
      flattenComments((c as Row).replies?.items, out, cap);
    }
  }
  return out;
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

  const addItems = (rawItems: Row[], source: string) => {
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

  const run = async (call: AlexandriaCall, label: string): Promise<Row | null> => {
    try {
      const data = await alexandriaOne<Row>(call, { force: opts.force, verbose: opts.verbose });
      searchesRun++;
      return data ?? {};
    } catch (err: any) {
      if (opts.verbose) console.log(chalk.yellow(`    ${label} failed: ${String(err.message ?? err).slice(0, 120)}`));
      return null;
    }
  };

  const postRows = (data: Row | null, cap: number): Row[] =>
    (Array.isArray(data?.posts) ? (data!.posts as Row[]) : []).slice(0, cap);

  // 1) Brand + competitor search queries; pain-point queries run as their own source labelled
  // `pain:` so the signal extractor can recognise them.
  for (const { queries, kind } of searchBatches(config)) {
    for (const query of queries) {
      const source = `${kind}:${query}`;
      if (opts.verbose) console.log(chalk.dim(`  Reddit search: ${query}`));
      for (const call of buildRedditActorInput(config, 'searches', [query])) {
        const data = await run(call, 'search');
        if (!data) continue;
        if (call.options?.filter === 'comments') {
          const rows = Array.isArray(data.comments) ? data.comments : Array.isArray(data.posts) ? data.posts : [];
          addItems((rows as Row[]).slice(0, config.maxItemsPerSearch).map((r) => fromScrapeCreatorsComment(r)), source);
        } else {
          addItems(postRows(data, config.maxItemsPerSearch).map(fromScrapeCreatorsPost), source);
        }
      }
    }
  }

  // 2) Subreddit hot feeds
  if (!opts.searchesOnly && config.subreddits.length) {
    if (opts.verbose) console.log(chalk.dim(`  Subreddits: ${config.subreddits.join(', ')}`));
    for (const call of buildRedditActorInput(config, 'subreddits', config.subreddits)) {
      const data = await run(call, `r/${call.options?.subreddit}`);
      addItems(postRows(data, config.subredditMaxItems ?? 15).map(fromScrapeCreatorsPost), 'subreddit-hot');
    }
  }

  // 3) Comment threads of the busiest posts that name the brand or a competitor
  const threads = items
    .filter((i) => i.type === 'post' && i.url && (i.brandHits.length || i.competitorHits.length) && i.numComments > 0)
    .sort((a, b) => b.numComments - a.numComments)
    .slice(0, Math.max(0, config.maxCommentThreads ?? 5));
  for (const post of threads) {
    if (opts.verbose) console.log(chalk.dim(`  Comments: ${post.url}`));
    const data = await run(
      { provider: 'scrapecreators', capability: 'reddit/post-comments', options: { url: post.url, trim: true } },
      'comments',
    );
    if (!data) continue;
    addItems(flattenComments(data.comments).map((c) => fromScrapeCreatorsComment(c, post.subreddit)), `comments:${post.id}`);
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
      source: 'firecrawl',
      schemaVersion: 1,
      searchesRun,
      itemsCollected: items.length,
    },
    items,
    signals,
    rollup,
  };
}
