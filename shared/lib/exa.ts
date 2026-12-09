import Exa from 'exa-js';
import { getConfig } from '../config.js';
import type { ScrapedPage } from '../pipeline/types.js';
import { withIntelCache } from './intel-cache.js';

const EXCLUDED_DOMAINS = [
  'reddit.com',
  'twitter.com',
  'x.com',
  'facebook.com',
  'quora.com',
  'tiktok.com',
  'youtube.com',
  'instagram.com',
  'pinterest.com',
  'linkedin.com',
];

let _client: Exa | null = null;

function getClient(): Exa | null {
  if (_client) return _client;
  const key = getConfig().exa.apiKey;
  if (!key) return null;
  _client = new Exa(key);
  return _client;
}

/** Check whether Exa is configured (API key present). */
export function isExaConfigured(): boolean {
  return !!getConfig().exa.apiKey;
}

export interface ExaSearchHit {
  url: string;
  title: string;
  text?: string;
  publishedDate?: string;
  author?: string;
  score?: number;
}

export interface ExaSearchOptions {
  numResults?: number;
  /** Restrict to these domains (competitor sites, etc.) */
  includeDomains?: string[];
  /** Drop social noise unless you explicitly want it */
  excludeDomains?: string[];
  /** Prefer recent content when true */
  recentDays?: number;
  category?: 'company' | 'news' | 'research paper' | 'github' | 'tweet' | 'personal site' | 'pdf';
  /** Use neural/auto semantic search */
  type?: 'auto' | 'neural' | 'keyword';
  maxCharacters?: number;
  /** Bypass intel-cache (default 7d) */
  force?: boolean;
  cacheTtlHours?: number;
  verbose?: boolean;
}

/**
 * General Exa search with optional contents — primary discovery for competitor content intel.
 * Cached by query + options (7d TTL) so re-scans don't re-spend.
 */
export async function exaSearch(
  query: string,
  opts: ExaSearchOptions = {},
): Promise<ExaSearchHit[]> {
  const client = getClient();
  if (!client) {
    throw new Error('EXA_API_KEY not set');
  }

  const numResults = opts.numResults ?? 8;
  const maxCharacters = opts.maxCharacters ?? 4000;
  const excludeDomains = opts.excludeDomains ?? EXCLUDED_DOMAINS;
  const type = opts.type ?? 'auto';

  // recentDays is relative — stabilize cache key on the day bucket, not wall-clock ISO
  const recentBucket =
    opts.recentDays && opts.recentDays > 0
      ? `${opts.recentDays}d@${new Date().toISOString().slice(0, 10)}`
      : null;

  const cacheParts = {
    query,
    numResults,
    maxCharacters,
    includeDomains: opts.includeDomains ?? null,
    excludeDomains,
    recentBucket,
    category: opts.category ?? null,
    type,
  };

  // Errors propagate out of the cached function so an outage is never stored
  // as "no results" for seven days; callers still get an empty array.
  try {
    return await withIntelCache(
    'exa',
    cacheParts,
    async () => {
      const startPublishedDate =
        opts.recentDays && opts.recentDays > 0
          ? new Date(Date.now() - opts.recentDays * 86400000).toISOString()
          : undefined;

      {
        const response = await client.searchAndContents(query, {
          numResults,
          type,
          text: { maxCharacters },
          includeDomains: opts.includeDomains?.length ? opts.includeDomains : undefined,
          excludeDomains: excludeDomains.length ? excludeDomains : undefined,
          startPublishedDate,
          category: opts.category,
        } as any);

        return (response.results || [])
          .filter((r) => r.url)
          .map((r) => {
            const row = r as {
              url: string;
              title?: string | null;
              text?: string;
              publishedDate?: string;
              author?: string;
              score?: number;
            };
            return {
              url: row.url,
              title: row.title || row.url,
              text: row.text || undefined,
              publishedDate: row.publishedDate,
              author: row.author,
              score: row.score,
            };
          });
      }
    },
    {
      force: opts.force,
      ttlHours: opts.cacheTtlHours,
      onHit: () => {
        if (opts.verbose) console.log(`    [cache hit] Exa: ${query.slice(0, 60)}`);
      },
      onMiss: () => {
        if (opts.verbose) console.log(`    [cache miss] Exa: ${query.slice(0, 60)}`);
      },
    },
  );
  } catch (err: any) {
    console.log(`    Warning: Exa search failed: ${err.message}`);
    return [];
  }
}

/**
 * Search Exa for data-rich pages and return them as ScrapedPage[].
 * Used by the research stage to supplement SERP data with data-rich pages.
 */
export async function exaSearchFacts(query: string, numResults = 5): Promise<ScrapedPage[]> {
  const hits = await exaSearch(query, { numResults, maxCharacters: 5000 }).catch(() => []);
  return hits
    .filter((r) => r.text)
    .map((r) => ({
      url: r.url,
      title: r.title || r.url,
      markdown: r.text!,
    }));
}

/**
 * Search Exa for a page that verifies a specific claim sentence.
 * Returns the first valid (non-social-media) result, or null.
 */
export async function exaVerifyClaim(claim: string): Promise<ScrapedPage | null> {
  try {
    const hits = await exaSearch(claim, { numResults: 3, maxCharacters: 2000 });
    for (const r of hits) {
      if (!r.text) continue;
      const urlLower = r.url.toLowerCase();
      if (EXCLUDED_DOMAINS.some((d) => urlLower.includes(d))) continue;
      return {
        url: r.url,
        title: r.title || r.url,
        markdown: r.text,
      };
    }
    return null;
  } catch (err: any) {
    console.log(`    Warning: Exa verify failed: ${err.message}`);
    return null;
  }
}
