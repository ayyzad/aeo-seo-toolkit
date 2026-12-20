/**
 * Firecrawl Alexandria: one key (FIRECRAWL_API_KEY) for every outside data provider the toolkit uses
 * (DataForSEO, Cloro, ScrapeCreators, Adyntel, Firecrawl Maps). Each call names a catalogued provider and
 * capability; up to 20 calls go in one request to POST /v2/scrape. Each result is in
 * `data.alexandria[i].data` (or `.records`), or `.error` when that call failed.
 *
 * Contracts and prices: the free Find Tools call (`provider: firecrawl`, `capability: find-tools`; see
 * findTools() below). CREDITS below is that catalogue's price list, read 2026-12-20;
 * dry runs print estimates from it, so refresh it when a provider changes its price.
 */
import { optional } from '../config.js';
import { withIntelCache } from './intel-cache.js';

const ENDPOINT = 'https://api.firecrawl.dev/v2/scrape';
/** Calls per request, as the API allows. */
export const MAX_CALLS = 20;

export interface AlexandriaCall {
  provider: string;
  capability: string;
  options?: Record<string, unknown>;
}

export interface AlexandriaError {
  code?: string;
  message: string;
  status?: number;
}

export interface AlexandriaResult<T = unknown> {
  provider: string;
  capability: string;
  data?: T;
  records?: unknown[];
  error?: AlexandriaError;
}

/** Credits per call (per record where noted in the catalogue), from Find Tools, 2026-12-20. */
export const CREDITS: Record<string, number> = {
  'dataforseo/keywords/search-volume': 38,
  'dataforseo/keywords/ideas': 6,
  'dataforseo/keywords/suggestions': 24,
  'dataforseo/keywords/difficulty': 13,
  'dataforseo/keywords/search-intent': 13,
  'dataforseo/domains/ranked-keywords': 6,
  'dataforseo/domains/overview': 24,
  'dataforseo/domains/competitors': 24,
  'dataforseo/backlinks/summary': 11,
  'dataforseo/serp/google-organic': 1,
  'cloro/search/google': 5,
  'cloro/search/news': 5,
  'cloro/search/google-product': 5,
  'cloro/answers/chatgpt': 5,
  'cloro/answers/chatgpt-shopping': 5,
  'cloro/answers/gemini': 5,
  'cloro/answers/ai-mode': 5,
  'cloro/answers/bing-ai-mode': 5,
  'scrapecreators/reddit/search-posts': 1,
  'scrapecreators/reddit/subreddit-posts': 1,
  'scrapecreators/reddit/post-comments': 1,
  'scrapecreators/instagram/user-posts': 1,
  'scrapecreators/tiktok/user-videos': 1,
  'scrapecreators/facebook/profile-posts': 1,
  'adyntel/meta-ads/library/advertiser': 5,
  'adyntel/google/ads': 5,
  'firecrawl-maps/businesses/search': 10,
  'firecrawl/find-tools': 0,
};

/** Price of one call, with the add-ons the contracts list: Cloro pages and AI Overview, DataForSEO SERP depth, Adyntel ad text. */
export function creditsFor(call: AlexandriaCall): number {
  const key = `${call.provider}/${call.capability}`;
  let c = CREDITS[key] ?? 0;
  if (call.provider === 'cloro' && call.capability === 'search/google') {
    const pages = Number(call.options?.pages ?? 1);
    if (pages > 1) c += 2 * (pages - 1);
    const inc = call.options?.include as Record<string, unknown> | undefined;
    if (inc?.aioverview || inc?.paaAioverview) c += 2;
  }
  // DataForSEO bills each started 10 SERP results as a page (depth defaults to 10).
  if (key === 'dataforseo/serp/google-organic') c *= Math.max(1, Math.ceil(Number(call.options?.depth ?? 10) / 10));
  // Adyntel's extracted ad text is a +5 add-on (contract, 2026-12-20).
  if (key === 'adyntel/google/ads' && call.options?.extract_text) c += 5;
  return c;
}

export const estimateCredits = (calls: AlexandriaCall[]) => calls.reduce((s, c) => s + creditsFor(c), 0);

/** Every call's price is known: an unknown capability would print a wrong estimate. */
export const unknownPrices = (calls: AlexandriaCall[]) =>
  [...new Set(calls.map((c) => `${c.provider}/${c.capability}`))].filter((k) => !(k in CREDITS));

export function isFirecrawlConfigured(): boolean {
  return Boolean(optional('FIRECRAWL_API_KEY', '').trim());
}

/** Running total for the process, so a command can print what it spent. */
export const alexandriaSpend = { credits: 0, calls: 0 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type AlexandriaFetch = (body: unknown) => Promise<{ status: number; json: any }>;

const httpFetch: AlexandriaFetch = async (body) => {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${optional('FIRECRAWL_API_KEY', '')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
};

let transport: AlexandriaFetch = httpFetch;
/** Tests replace the network; pass nothing to restore it. */
export function useAlexandriaFetch(fn?: AlexandriaFetch): void {
  transport = fn ?? httpFetch;
}

async function send(calls: AlexandriaCall[]): Promise<AlexandriaResult[]> {
  for (let attempt = 0; ; attempt++) {
    const { status, json } = await transport({ alexandria: calls.map((c) => ({ provider: c.provider, capability: c.capability, options: c.options ?? {} })) });
    if ((status === 429 || status >= 500) && attempt < 3) {
      await sleep(3000 * (attempt + 1));
      continue;
    }
    if (status === 401 || status === 403) throw new Error(`Firecrawl refused the key (HTTP ${status}). Check FIRECRAWL_API_KEY (npm run doctor).`);
    if (status === 402) throw new Error('Firecrawl: out of credits (HTTP 402). Top up the plan, then run again.');
    const results = json?.data?.alexandria;
    if (!Array.isArray(results)) {
      const msg = json?.error ?? json?.message ?? `HTTP ${status}`;
      return calls.map((c) => ({ provider: c.provider, capability: c.capability, error: { message: String(msg), status } }));
    }
    return calls.map((c, i) => {
      const r = results[i] ?? {};
      if (!r.error) {
        alexandriaSpend.credits += creditsFor(c);
        alexandriaSpend.calls += 1;
      }
      return { provider: c.provider, capability: c.capability, data: r.data, records: r.records, error: r.error };
    });
  }
}

/** Run calls in batches of MAX_CALLS. One result per call, in order; a failed call carries `error`. */
export async function alexandria(calls: AlexandriaCall[]): Promise<AlexandriaResult[]> {
  if (!calls.length) return [];
  if (!isFirecrawlConfigured()) throw new Error('FIRECRAWL_API_KEY is not set (npm run doctor). Every outside data source goes through Firecrawl.');
  const out: AlexandriaResult[] = [];
  for (let i = 0; i < calls.length; i += MAX_CALLS) out.push(...(await send(calls.slice(i, i + MAX_CALLS))));
  return out;
}

/**
 * One call, cached in data/intel-cache.db like the clients it replaces (default 7 days), so a rerun of the
 * same week does not pay twice. Throws on a failed call, with the provider's message.
 */
export async function alexandriaOne<T = unknown>(
  call: AlexandriaCall,
  opts: { force?: boolean; cacheTtlHours?: number; verbose?: boolean; onCacheHit?: () => void } = {},
): Promise<T> {
  const label = `${call.provider}/${call.capability}`;
  return withIntelCache(
    'alexandria',
    call,
    async () => {
      const [r] = await alexandria([call]);
      if (r!.error) throw new Error(`${label}: ${r!.error.message}${r!.error.status ? ` (${r!.error.status})` : ''}`);
      return (r!.data ?? r!.records ?? null) as T;
    },
    {
      force: opts.force,
      ttlHours: opts.cacheTtlHours ?? 24 * 7,
      onHit: () => {
        opts.onCacheHit?.();
        if (opts.verbose) console.log(`    [cache hit] ${label}`);
      },
      onMiss: () => {
        if (opts.verbose) console.log(`    [cache miss] ${label} (${creditsFor(call)} credits)`);
      },
    },
  );
}

/** Free: the catalogue entry (inputs, response shape, price) for one capability or a whole provider. */
export async function findTools(sel: { providers?: string[]; capabilities?: string[]; query?: string; expand?: string[]; limit?: number }) {
  const [r] = await alexandria([{ provider: 'firecrawl', capability: 'find-tools', options: { level: 'tools', limit: 100, ...sel } }]);
  if (r!.error) throw new Error(`find-tools: ${r!.error.message}`);
  return ((r!.data as any)?.items ?? []) as Array<{ provider: string; capability: string; description?: string; creditsCost?: number; perRecord?: boolean; options?: unknown; response?: unknown }>;
}
