/**
 * Google web and news results, through Firecrawl Alexandria's Cloro provider (FIRECRAWL_API_KEY).
 * The module keeps its old name and exports so callers did not change; it no longer calls Serper.
 *
 * - `cloro/search/google`: one results page, 5 credits (contract: cloro--search_google.json).
 * - `cloro/search/news`: Google News, 5 credits (contract: cloro--search_news.json).
 *
 * Calls are cached 7 days in data/intel-cache.db (alexandriaOne), so `searchGoogle` and `searchGoogleRaw`
 * for the same query share one paid call.
 */
import type { SerpData } from '../pipeline/types.js';
import { alexandriaOne, creditsFor, type AlexandriaCall } from './alexandria.js';

/** Serper searched google.com in English by default; keep that. Cloro needs `gl` with a query. */
const GL = 'us';
const HL = 'en';

/**
 * The Google call both web functions make. No `include.aioverview`: that add-on costs +2 credits and its
 * citation links are being tested separately, so the AI Overview stays with DataForSEO for now.
 */
export const googleSearchCall = (query: string): AlexandriaCall => ({
  provider: 'cloro',
  capability: 'search/google',
  options: { query, gl: GL, hl: HL },
});

export const googleNewsCall = (query: string): AlexandriaCall => ({
  provider: 'cloro',
  capability: 'search/news',
  options: { query, gl: GL, hl: HL },
});

/** Credits for one `searchGoogle` / `searchGoogleRaw` call, for dry runs. */
export const GOOGLE_SEARCH_CREDITS = creditsFor(googleSearchCall(''));

type Obj = Record<string, any>;

/** Cloro's result sits under `result`; accept it bare too. */
function resultOf(data: unknown): Obj {
  const d = (data ?? {}) as Obj;
  return (d.result ?? d) as Obj;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function mapOrganic(rows: unknown): SerpData['organic'] {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r: Obj, i: number) => ({
      title: str(r?.title),
      url: str(r?.link ?? r?.url),
      snippet: str(r?.snippet ?? r?.description),
      position: typeof r?.position === 'number' ? r.position : i + 1,
    }))
    .filter((r) => r.url);
}

/** PAA rows and related searches come as objects; take the text field, or a bare string. */
function texts(rows: unknown, ...keys: string[]): string[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => (typeof r === 'string' ? r : keys.map((k) => str((r as Obj)?.[k])).find(Boolean) ?? ''))
    .filter(Boolean);
}

async function google(query: string): Promise<Obj> {
  return resultOf(await alexandriaOne(googleSearchCall(query)));
}

export async function searchGoogle(query: string): Promise<SerpData> {
  const r = await google(query);
  return {
    organic: mapOrganic(r.organicResults),
    peopleAlsoAsk: texts(r.peopleAlsoAsk, 'question', 'title'),
    relatedSearches: texts(r.relatedSearches, 'query', 'title', 'text'),
  };
}

export async function searchGoogleNews(query: string): Promise<SerpData> {
  const r = resultOf(await alexandriaOne(googleNewsCall(query)));
  return {
    organic: mapOrganic(r.newsResults),
    // Google News has neither block.
    peopleAlsoAsk: [],
    relatedSearches: [],
  };
}

/**
 * The SERP-feature blocks that `searchGoogle` drops (answer box, knowledge graph, PAA). Used by
 * `serp-check` to work out what is sitting above our result and absorbing the click when we rank well
 * but nobody clicks.
 *
 * Kept separate from `searchGoogle` so the pipeline's SerpData contract is unchanged.
 */
export interface RawSerpFeatures {
  organic: Array<{ title: string; url: string; snippet: string; position: number }>;
  answerBox: { title?: string; snippet?: string; link?: string } | null;
  /** Always null here: the AI Overview add-on is not requested (see googleSearchCall). */
  aiOverview: { snippet?: string; sources?: string[] } | null;
  knowledgeGraph: { title?: string; type?: string } | null;
  peopleAlsoAsk: string[];
  /** Feature block keys Google showed (Cloro's names), for anything not modelled above. */
  featureKeys: string[];
}

/** Keys that are not SERP features. */
const NOT_FEATURES = new Set(['organicResults', 'html', 'markdown', 'url', 'query', 'success', 'searchParameters', 'credits']);

export async function searchGoogleRaw(query: string): Promise<RawSerpFeatures> {
  const r = await google(query);
  // The contract lists no answer box; Cloro may return one as additional fields under either name.
  const box = (r.featuredSnippet ?? r.answerBox ?? null) as Obj | null;
  const kg = (r.knowledgeGraph ?? null) as Obj | null;
  const present = (v: unknown) => v != null && !(Array.isArray(v) && v.length === 0);
  return {
    organic: mapOrganic(r.organicResults),
    answerBox: box ? { title: box.title, snippet: box.snippet ?? box.text, link: box.link ?? box.url } : null,
    aiOverview: null,
    knowledgeGraph: kg ? { title: kg.title, type: kg.type ?? kg.subtitle } : null,
    peopleAlsoAsk: texts(r.peopleAlsoAsk, 'question', 'title'),
    featureKeys: Object.keys(r).filter((k) => !NOT_FEATURES.has(k) && present(r[k])),
  };
}
