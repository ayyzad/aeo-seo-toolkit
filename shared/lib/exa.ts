/**
 * Semantic-ish web search with page text. Keeps the Exa names and types so callers did not change; it now
 * runs on Firecrawl's search endpoint (firecrawl-search.ts), with FIRECRAWL_API_KEY.
 */
import type { ScrapedPage } from '../pipeline/types.js';
import { isFirecrawlConfigured } from './alexandria.js';
import { firecrawlSearch, type FirecrawlSearchRequest } from './firecrawl-search.js';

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

/** Exa is gone: the same search runs on Firecrawl's search endpoint, with the same key as everything else. */
export function isExaConfigured(): boolean {
  return isFirecrawlConfigured();
}

export interface ExaSearchHit {
  url: string;
  title: string;
  text?: string;
  /** Set for news results only: Firecrawl's web results carry no date. */
  publishedDate?: string;
  /** No source any more: always undefined. */
  author?: string;
  /** No source any more (Firecrawl returns rank order, no score): always undefined. */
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
  /**
   * Mapped where Firecrawl has an equivalent: news → news source, research paper → research category,
   * pdf → pdf category, github → developer category. company / tweet / personal site are ignored.
   */
  category?: 'company' | 'news' | 'research paper' | 'github' | 'tweet' | 'personal site' | 'pdf';
  /** Ignored: Firecrawl search has no neural/keyword switch. Kept so callers compile. */
  type?: 'auto' | 'neural' | 'keyword';
  /** Page markdown is cut to this many characters. */
  maxCharacters?: number;
  /** Bypass intel-cache (default 7d) */
  force?: boolean;
  cacheTtlHours?: number;
  verbose?: boolean;
}

const CATEGORY: Partial<Record<NonNullable<ExaSearchOptions['category']>, 'research' | 'pdf' | 'developer'>> = {
  'research paper': 'research',
  pdf: 'pdf',
  github: 'developer',
};

/** The Firecrawl search request an exaSearch call makes (exported for tests and cost estimates). */
export function exaSearchRequest(query: string, opts: ExaSearchOptions = {}): FirecrawlSearchRequest {
  const category = opts.category ? CATEGORY[opts.category] : undefined;
  return {
    query,
    limit: opts.numResults ?? 8,
    sources: opts.category === 'news' ? ['news'] : undefined,
    categories: category ? [category] : undefined,
    includeDomains: opts.includeDomains?.length ? opts.includeDomains : undefined,
    excludeDomains: opts.excludeDomains ?? EXCLUDED_DOMAINS,
    // A day bucket, so the cache key is stable within a day.
    date:
      opts.recentDays && opts.recentDays > 0
        ? { from: new Date(Date.now() - opts.recentDays * 86400000).toISOString().slice(0, 10) }
        : undefined,
    scrape: true,
  };
}

/**
 * Web search with page contents: primary discovery for competitor content intel. Now Firecrawl search
 * (2 credits per 10 results + 1 per scraped page; see firecrawl-search.ts). Cached by request (7d TTL),
 * so re-scans don't re-spend. Returns [] on failure, as before.
 */
export async function exaSearch(query: string, opts: ExaSearchOptions = {}): Promise<ExaSearchHit[]> {
  if (!isFirecrawlConfigured()) {
    throw new Error('FIRECRAWL_API_KEY not set');
  }
  const maxCharacters = opts.maxCharacters ?? 4000;
  try {
    const hits = await firecrawlSearch(exaSearchRequest(query, opts), {
      force: opts.force,
      cacheTtlHours: opts.cacheTtlHours,
      onHit: () => {
        if (opts.verbose) console.log(`    [cache hit] Firecrawl search: ${query.slice(0, 60)}`);
      },
      onMiss: () => {
        if (opts.verbose) console.log(`    [cache miss] Firecrawl search: ${query.slice(0, 60)}`);
      },
    });
    return (hits ?? []).map((h) => ({
      url: h.url,
      title: h.title || h.url,
      text: h.markdown ? h.markdown.slice(0, maxCharacters) : undefined,
      publishedDate: h.date,
    }));
  } catch (err: any) {
    console.log(`    Warning: Firecrawl search failed: ${err.message}`);
    return [];
  }
}

/**
 * Search for data-rich pages and return them as ScrapedPage[].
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
 * Search for a page that verifies a specific claim sentence.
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
    console.log(`    Warning: claim search failed: ${err.message}`);
    return null;
  }
}
