import Firecrawl from 'firecrawl';
import { getConfig } from '../config.js';
import type { ScrapedPage } from '../pipeline/types.js';
import { withIntelCache } from './intel-cache.js';

let _client: Firecrawl | null = null;

function getClient(): Firecrawl {
  if (!_client) {
    _client = new Firecrawl({ apiKey: getConfig().firecrawl.apiKey });
  }
  return _client;
}

export interface FirecrawlScrapeOptions {
  /** Bypass intel-cache (default 7d) */
  force?: boolean;
  cacheTtlHours?: number;
  verbose?: boolean;
}

/**
 * Scrape a single URL via Firecrawl.
 * Cached in data/intel-cache.db (7d) in addition to per-site scrape_cache
 * used by the blog research stage — covers competitor-content and other
 * direct callers that don't go through site-scoped scrape_cache.
 */
export async function scrapePage(
  url: string,
  opts: FirecrawlScrapeOptions = {},
): Promise<ScrapedPage | null> {
  try {
    return await withIntelCache(
      'firecrawl',
      { url, formats: ['markdown'], maxChars: 5000 },
      async () => {
        const client = getClient();
        const result = await client.scrape(url, {
          formats: ['markdown'],
        });

        if (!result.markdown) {
          return null;
        }

        return {
          url,
          title: result.metadata?.title || url,
          markdown: result.markdown.slice(0, 5000), // Cap at 5k chars
        };
      },
      {
        force: opts.force,
        ttlHours: opts.cacheTtlHours,
        onHit: () => {
          if (opts.verbose) console.log(`    [cache hit] Firecrawl: ${url.slice(0, 80)}`);
        },
      },
    );
  } catch (err: any) {
    // Don't fail the pipeline if one scrape fails
    console.log(`    Warning: Failed to scrape ${url}: ${err.message}`);
    return null;
  }
}
