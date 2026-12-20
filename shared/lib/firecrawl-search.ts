/**
 * Firecrawl's own web search (POST https://api.firecrawl.dev/v2/search), with page markdown for each
 * result. Not an Alexandria call, so it has its own small transport; same key (FIRECRAWL_API_KEY).
 *
 * Price (Firecrawl OpenAPI, paths['/search'].post, request property `lane`): the default `instant` lane is
 * "2 credits per 10 results". Scraping each result (scrapeOptions) is billed as a scrape on top; the OpenAPI
 * states no base scrape price (only PDFs, 1 credit a page), so estimates use Firecrawl's standard 1 credit a
 * page. The response's `creditsUsed` is what is added to the running total.
 */
import { optional } from '../config.js';
import { alexandriaSpend, isFirecrawlConfigured } from './alexandria.js';
import { withIntelCache } from './intel-cache.js';

const ENDPOINT = 'https://api.firecrawl.dev/v2/search';

export interface FirecrawlSearchRequest {
  query: string;
  /** 1 to 100; per source. */
  limit?: number;
  sources?: Array<'web' | 'news'>;
  categories?: Array<'developer' | 'research' | 'pdf'>;
  includeDomains?: string[];
  excludeDomains?: string[];
  /** YYYY-MM-DD bounds. */
  date?: { from?: string; to?: string };
  country?: string;
  /** Fetch each result's main-content markdown (billed as a scrape per result). */
  scrape?: boolean;
}

export interface FirecrawlSearchHit {
  url: string;
  title: string;
  /** Search snippet. */
  description?: string;
  markdown?: string;
  /** News results only. */
  date?: string;
}

/** Estimated credits for one search: 2 per 10 results, plus 1 per scraped result. */
export function firecrawlSearchCredits(limit = 10, scrape = true): number {
  return 2 * Math.ceil(limit / 10) + (scrape ? limit : 0);
}

export type FirecrawlSearchFetch = (body: unknown) => Promise<{ status: number; json: any }>;

const httpFetch: FirecrawlSearchFetch = async (body) => {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${optional('FIRECRAWL_API_KEY', '')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
};

let transport: FirecrawlSearchFetch = httpFetch;
/** Tests replace the network; pass nothing to restore it. */
export function useFirecrawlSearchFetch(fn?: FirecrawlSearchFetch): void {
  transport = fn ?? httpFetch;
}

/** Hostname only: the API rejects a protocol or path. */
const host = (d: string) => d.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();

export function searchBody(req: FirecrawlSearchRequest): Record<string, unknown> {
  const include = [...new Set((req.includeDomains ?? []).map(host).filter(Boolean))];
  // Exact duplicates across both lists are a 400: an included domain wins.
  const exclude = [...new Set((req.excludeDomains ?? []).map(host).filter((d) => d && !include.includes(d)))];
  const body: Record<string, unknown> = { query: req.query, limit: req.limit ?? 10 };
  if (req.sources?.length) body.sources = req.sources.map((type) => ({ type }));
  if (req.categories?.length) body.categories = req.categories;
  if (include.length) body.includeDomains = include;
  if (exclude.length) body.excludeDomains = exclude;
  if (req.date) body.date = req.date;
  if (req.country) body.country = req.country;
  if (req.scrape) body.scrapeOptions = { formats: ['markdown'], onlyMainContent: true };
  return body;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function send(body: Record<string, unknown>): Promise<FirecrawlSearchHit[]> {
  for (let attempt = 0; ; attempt++) {
    const { status, json } = await transport(body);
    if ((status === 429 || status >= 500) && attempt < 3) {
      await sleep(3000 * (attempt + 1));
      continue;
    }
    if (status === 401 || status === 403) throw new Error(`Firecrawl refused the key (HTTP ${status}). Check FIRECRAWL_API_KEY (npm run doctor).`);
    if (status === 402) throw new Error('Firecrawl: out of credits (HTTP 402). Top up the plan, then run again.');
    if (status >= 400 || !json?.success) throw new Error(`Firecrawl search: ${json?.error ?? json?.message ?? `HTTP ${status}`}`);
    alexandriaSpend.credits += Number(json.creditsUsed ?? 0);
    alexandriaSpend.calls += 1;
    const d = json.data ?? {};
    const rows: any[] = [...(Array.isArray(d.web) ? d.web : []), ...(Array.isArray(d.news) ? d.news : [])];
    return rows
      .filter((r) => r?.url)
      .map((r) => ({
        url: String(r.url),
        title: String(r.title || r.metadata?.title || r.url),
        description: r.description ?? r.snippet ?? undefined,
        markdown: r.markdown || undefined,
        date: r.date ?? undefined,
      }));
  }
}

/** One search, cached in data/intel-cache.db (default 7 days). Errors throw and are never cached. */
export async function firecrawlSearch(
  req: FirecrawlSearchRequest,
  opts: { force?: boolean; cacheTtlHours?: number; onHit?: () => void; onMiss?: () => void } = {},
): Promise<FirecrawlSearchHit[]> {
  if (!isFirecrawlConfigured()) throw new Error('FIRECRAWL_API_KEY is not set (npm run doctor).');
  const body = searchBody(req);
  return withIntelCache('firecrawl', { endpoint: 'search', ...body }, () => send(body), {
    force: opts.force,
    ttlHours: opts.cacheTtlHours,
    onHit: opts.onHit,
    onMiss: opts.onMiss,
  });
}
