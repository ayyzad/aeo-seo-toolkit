/**
 * Scrape social accounts via Firecrawl (ScrapeCreators user posts) and normalize into SocialPost[].
 */

import chalk from 'chalk';
import { alexandriaOne, type AlexandriaCall } from '../lib/alexandria.js';
import { enabledAccounts, loadSocialRegistry, resolveAccounts } from './registry.js';
import { normalizeApifyItem } from './normalize.js';
import type { SocialAccountConfig, SocialPlatform, SocialPost, SocialRegistry } from './types.js';

export interface ScrapeOptions {
  siteId: string;
  /**
   * Only these accounts — id, @username, or brand (e.g. steamwell-instagram, steamwell_coffee, Steamwell).
   * Explicit selection bypasses enabled:false.
   */
  accountIds?: string[];
  role?: 'own' | 'competitor';
  platform?: 'instagram' | 'tiktok' | 'facebook';
  resultsLimit?: number;
  /** Retired (Apify actor run timeout); ignored. */
  timeoutMs?: number;
  verbose?: boolean;
  /** Bypass the 7-day intel cache */
  force?: boolean;
}

export interface ScrapeResult {
  posts: SocialPost[];
  scraped: string[];
  failed: Array<{ accountId: string; error: string }>;
  registry: SocialRegistry;
}

const CAPABILITY: Record<SocialPlatform, string> = {
  instagram: 'instagram/user-posts',
  tiktok: 'tiktok/user-videos',
  facebook: 'facebook/profile-posts',
};

/** Pages are about a dozen posts; a run reads at most this many pages per account (1 credit each). */
const POSTS_PER_PAGE = 12;
const MAX_PAGES = 5;

/** Most pages (calls) one account can cost for a posts limit. */
export function maxPagesFor(resultsLimit: number): number {
  return Math.min(MAX_PAGES, Math.max(1, Math.ceil(resultsLimit / POSTS_PER_PAGE)));
}

/**
 * The first-page Firecrawl call for one account (ScrapeCreators, 1 credit). `cursor` asks for a later page.
 * resultsLimit is applied after the fetch (the API has no page-size option).
 */
export function buildActorInput(
  account: SocialAccountConfig,
  _resultsLimit: number,
  cursor?: string,
): AlexandriaCall {
  const user = account.username;
  const capability = CAPABILITY[account.platform];
  if (account.platform === 'instagram') {
    return { provider: 'scrapecreators', capability, options: { handle: user, trim: true, ...(cursor ? { next_max_id: cursor } : {}) } };
  }
  if (account.platform === 'tiktok') {
    return { provider: 'scrapecreators', capability, options: { handle: user, sort_by: 'latest', trim: true, ...(cursor ? { max_cursor: cursor } : {}) } };
  }
  // Facebook page posts (first-class — same as IG/TT)
  return { provider: 'scrapecreators', capability, options: { url: `https://www.facebook.com/${user}`, ...(cursor ? { cursor } : {}) } };
}

type Row = Record<string, any>;

const isoFromUnix = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? new Date(v * (v < 1e12 ? 1000 : 1)).toISOString() : undefined;

/** One page's rows, mapped to the row shape normalizeApifyItem reads, and the next-page cursor. */
export function readSocialPage(platform: SocialPlatform, data: Row | null | undefined): { rows: Row[]; next?: string } {
  if (platform === 'instagram') {
    const rows = (Array.isArray(data?.items) ? data!.items : []).map((r: Row) => ({
      id: r?.id,
      shortCode: r?.code,
      url: r?.url ?? (r?.code ? `https://www.instagram.com/p/${r.code}/` : undefined),
      likesCount: r?.like_count,
      commentsCount: r?.comment_count,
      videoPlayCount: r?.play_count ?? r?.ig_play_count,
      caption: typeof r?.caption === 'string' ? r.caption : r?.caption?.text,
      timestamp: isoFromUnix(r?.taken_at),
      // Shares are not in the contract: 0.
    }));
    const next = data?.more_available !== false && data?.next_max_id ? String(data.next_max_id) : undefined;
    return { rows, next };
  }
  if (platform === 'tiktok') {
    const rows = (Array.isArray(data?.aweme_list) ? data!.aweme_list : []).map((r: Row) => ({
      id: r?.aweme_id ?? r?.id,
      url: r?.share_url?.split?.('?')[0],
      diggCount: r?.statistics?.digg_count,
      commentCount: r?.statistics?.comment_count,
      shareCount: r?.statistics?.share_count,
      playCount: r?.statistics?.play_count,
      text: r?.desc,
      createTime: r?.create_time,
      // Subtitle text is not in this response (the Apify actor downloaded subtitles): transcript stays empty.
    }));
    const next = data?.has_more !== false && data?.has_more !== 0 && data?.max_cursor ? String(data.max_cursor) : undefined;
    return { rows, next };
  }
  const rows = (Array.isArray(data?.posts) ? data!.posts : []).map((r: Row) => ({
    id: r?.id,
    url: r?.url ?? r?.permalink,
    reactionCount: r?.reactionCount,
    comments: r?.commentCount,
    // Shares and video views are not in the contract: 0.
    text: r?.text,
    time: isoFromUnix(r?.publishTime),
  }));
  return { rows, next: data?.cursor ? String(data.cursor) : undefined };
}

export async function scrapeSocialAccounts(opts: ScrapeOptions): Promise<ScrapeResult> {
  const registry = loadSocialRegistry(opts.siteId);
  let accounts: SocialAccountConfig[];

  if (opts.accountIds?.length) {
    // Explicit list — resolve by id/username/brand; do not require enabled
    accounts = resolveAccounts(registry, opts.accountIds);
    if (opts.platform) {
      accounts = accounts.filter((a) => a.platform === opts.platform);
    }
    if (opts.role) {
      accounts = accounts.filter((a) => a.role === opts.role);
    }
  } else {
    accounts = enabledAccounts(registry, {
      role: opts.role,
      platform: opts.platform,
    });
  }

  const limit = opts.resultsLimit ?? registry.resultsLimit;
  const posts: SocialPost[] = [];
  const scraped: string[] = [];
  const failed: Array<{ accountId: string; error: string }> = [];

  for (const account of accounts) {
    try {
      if (opts.verbose) {
        console.log(chalk.dim(`  Scraping ${account.platform} @${account.username} (${account.role})…`));
      }
      const accountPosts: SocialPost[] = [];
      const ids = new Set<string>();
      let rawCount = 0;
      let cursor: string | undefined;
      for (let page = 0; page < maxPagesFor(limit) && accountPosts.length < limit; page++) {
        const data = await alexandriaOne<Row>(buildActorInput(account, limit, cursor), {
          force: opts.force,
          verbose: opts.verbose,
        });
        const { rows, next } = readSocialPage(account.platform, data);
        rawCount += rows.length;
        const before = accountPosts.length;
        for (const row of rows) {
          const post = normalizeApifyItem(row, account);
          if (post && !ids.has(post.id) && accountPosts.length < limit) {
            ids.add(post.id);
            accountPosts.push(post);
          }
        }
        // Stop at the last page, or when a page brought nothing new (a cursor that repeats the feed).
        if (!next || next === cursor || accountPosts.length === before) break;
        cursor = next;
      }
      posts.push(...accountPosts);
      scraped.push(account.id);
      if (opts.verbose) {
        console.log(chalk.dim(`    → ${accountPosts.length} posts from ${rawCount} raw items`));
      }
    } catch (err: any) {
      const message = err?.message || String(err);
      failed.push({ accountId: account.id, error: message });
      if (opts.verbose) {
        console.log(chalk.yellow(`    ✗ ${account.id}: ${message.slice(0, 120)}`));
      }
    }
  }

  posts.sort((a, b) => b.metrics.engagement - a.metrics.engagement);
  return { posts, scraped, failed, registry };
}
