/**
 * Scrape social accounts via Apify and normalize into SocialPost[].
 */

import chalk from 'chalk';
import { runActorAndGetItems } from '../lib/apify.js';
import {
  actorForPlatform,
  enabledAccounts,
  loadSocialRegistry,
  resolveAccounts,
} from './registry.js';
import { normalizeApifyItem } from './normalize.js';
import type { SocialAccountConfig, SocialPost, SocialRegistry } from './types.js';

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
  /** Timeout per actor run */
  timeoutMs?: number;
  verbose?: boolean;
  /** Bypass Apify intel-cache */
  force?: boolean;
}

export interface ScrapeResult {
  posts: SocialPost[];
  scraped: string[];
  failed: Array<{ accountId: string; error: string }>;
  registry: SocialRegistry;
}

/**
 * Build Apify actor input for a single account.
 * Inputs follow common store actor schemas; override actors in social-accounts.json if shapes differ.
 */
export function buildActorInput(
  account: SocialAccountConfig,
  resultsLimit: number,
): Record<string, unknown> {
  const user = account.username;

  if (account.platform === 'instagram') {
    return {
      directUrls: [`https://www.instagram.com/${user}/`],
      resultsType: 'posts',
      resultsLimit,
      searchType: 'user',
      addParentData: false,
    };
  }

  if (account.platform === 'tiktok') {
    // clockworks/tiktok-scraper (+ free-tiktok-scraper) accept profiles.
    // Subtitles on so we can analyze spoken content when the actor returns them.
    return {
      profiles: [user],
      resultsPerPage: resultsLimit,
      shouldDownloadVideos: false,
      shouldDownloadCovers: false,
      shouldDownloadSubtitles: true,
      shouldDownloadSlideshowImages: false,
    };
  }

  // Facebook page posts (first-class — same as IG/TT)
  return {
    startUrls: [{ url: `https://www.facebook.com/${user}` }],
    resultsLimit,
    captionText: true,
  };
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
      const actorId = actorForPlatform(registry, account.platform);
      const input = buildActorInput(account, limit);
      const { items, fromCache } = await runActorAndGetItems<Record<string, unknown>>(
        actorId,
        input,
        {
          timeoutMs: opts.timeoutMs ?? 8 * 60 * 1000,
          itemLimit: limit * 2,
          force: opts.force,
          verbose: opts.verbose,
        },
      );
      if (opts.verbose && fromCache) {
        console.log(chalk.dim(`    (from cache)`));
      }

      let count = 0;
      for (const item of items) {
        const post = normalizeApifyItem(item, account);
        if (post) {
          posts.push(post);
          count++;
        }
      }
      scraped.push(account.id);
      if (opts.verbose) {
        console.log(chalk.dim(`    → ${count} posts from ${items.length} raw items`));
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
