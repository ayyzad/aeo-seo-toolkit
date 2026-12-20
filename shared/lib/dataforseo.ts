/**
 * DataForSEO data — keyword + competitor organic intelligence.
 *
 * Transport: Firecrawl Alexandria (FIRECRAWL_API_KEY), provider `dataforseo`. Each Labs/SERP/backlinks endpoint
 * the toolkit used maps to one catalogued capability (ALEXANDRIA_ROUTES) that returns the same DataForSEO
 * envelope (`tasks[0].result`), so the parsers below are unchanged. Cached in intel-cache (default 7d).
 *
 * The Google AI Overview (getAiOverview) comes from Cloro's Google search instead: the Alexandria SERP
 * capability does not load overviews, and Cloro returns their sources as real URLs. No DataForSEO account is
 * needed for anything.
 */

import { optional } from '../config.js';
import { withIntelCache } from './intel-cache.js';
import { alexandria, alexandriaOne, creditsFor, isFirecrawlConfigured, type AlexandriaCall } from './alexandria.js';
import {
  andFilterClauses,
  rankedKeywordsScopeFilters,
  stripWww,
  type ResearchTarget,
} from './dataforseo-scope.js';

export type { ResearchScope, ResearchTarget } from './dataforseo-scope.js';
export { parseResearchTarget, rankedKeywordsScopeFilters } from './dataforseo-scope.js';


/** US Google location */
export const DFS_LOCATION_US = 2840;
export const DFS_LANG_EN = 'en';

/** Can run the DataForSEO tools: they go through Firecrawl, so this is the Firecrawl key. */
export function isDataForSeoConfigured(): boolean {
  return isFirecrawlConfigured();
}

export interface DfsTaskResponse<T = unknown> {
  version: string;
  status_code: number;
  status_message: string;
  time: string;
  /**
   * Through Alexandria: the Firecrawl credits this call is priced at (creditsFor), not dollars; the
   * envelope's own `cost` is not relied on. Direct calls (getAiOverview): DataForSEO's USD cost.
   */
  cost: number;
  tasks_count: number;
  tasks_error: number;
  tasks: Array<{
    id: string;
    status_code: number;
    status_message: string;
    time: string;
    cost: number;
    result_count: number;
    path: string[];
    data: Record<string, unknown>;
    result: T[] | null;
  }>;
}

/** DataForSEO endpoint → Alexandria capability (provider `dataforseo`). */
export const ALEXANDRIA_ROUTES: Record<string, string> = {
  '/dataforseo_labs/google/ranked_keywords/live': 'domains/ranked-keywords',
  '/dataforseo_labs/google/domain_rank_overview/live': 'domains/overview',
  '/dataforseo_labs/google/competitors_domain/live': 'domains/competitors',
  '/dataforseo_labs/google/keyword_suggestions/live': 'keywords/suggestions',
  '/serp/google/organic/live/regular': 'serp/google-organic',
  '/backlinks/summary/live': 'backlinks/summary',
};

/** The Alexandria contracts take `filters` as a JSON string, not an array; and cap `limit` at 700, SERP `depth` at 100. */
export function toAlexandriaOptions(task: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...task };
  if (Array.isArray(out.filters)) {
    if (out.filters.length === 0) delete out.filters;
    else out.filters = JSON.stringify(out.filters);
  }
  if (typeof out.limit === 'number') out.limit = Math.min(out.limit, 700);
  if (typeof out.depth === 'number') out.depth = Math.min(out.depth, 100);
  return out;
}

/** The capability returns the envelope; tolerate a bare `tasks` array too. */
function asEnvelope<T>(data: unknown): DfsTaskResponse<T> {
  if (Array.isArray(data)) return { status_code: 20000, tasks: data } as unknown as DfsTaskResponse<T>;
  return (data ?? { status_code: 20000, tasks: [] }) as DfsTaskResponse<T>;
}

function envelopeError(json: { status_code?: number; status_message?: string; tasks?: Array<{ status_code: number; status_message: string }> }, path: string): string | null {
  if (json.status_code != null && json.status_code !== 20000) {
    return `DataForSEO ${path}: ${json.status_message} (code ${json.status_code})`;
  }
  const failed = (json.tasks ?? []).find((t) => t.status_code != null && t.status_code !== 20000);
  return failed ? `DataForSEO task ${path}: ${failed.status_message} (${failed.status_code})` : null;
}

type PostOpts = { force?: boolean; cacheTtlHours?: number; verbose?: boolean; onCacheHit?: () => void };

/**
 * Send tasks[0] to the Alexandria capability for `path` and return the DataForSEO envelope.
 * Only one task per call (every caller sends one).
 */
export async function dataForSeoPost<T = unknown>(
  path: string,
  tasks: Record<string, unknown>[],
  opts: PostOpts = {},
): Promise<DfsTaskResponse<T>> {
  const capability = ALEXANDRIA_ROUTES[path];
  if (!capability) throw new Error(`DataForSEO ${path} has no Firecrawl capability`);
  if (!isDataForSeoConfigured()) {
    throw new Error('FIRECRAWL_API_KEY is not set (DataForSEO data goes through Firecrawl)');
  }
  const call: AlexandriaCall = { provider: 'dataforseo', capability, options: toAlexandriaOptions(tasks[0] ?? {}) };

  let hit = false;
  const once = (force?: boolean) =>
    alexandriaOne<unknown>(call, {
      ...opts,
      force,
      onCacheHit: () => {
        hit = true;
      },
    });
  let json = asEnvelope<T>(await once(opts.force));
  let err = envelopeError(json, path);
  // alexandriaOne caches whatever came back: a task-level error read from the cache is fetched again
  // (and overwritten) rather than repeated for 7 days, as the direct client never cached one.
  if (err && hit) {
    hit = false;
    json = asEnvelope<T>(await once(true));
    err = envelopeError(json, path);
  }
  if (err) throw new Error(err);
  if (hit) opts.onCacheHit?.();
  return { ...json, cost: creditsFor(call) };
}

// ── Normalized Labs shapes ─────────────────────────────────────────────

export interface RankedKeyword {
  keyword: string;
  searchVolume: number | null;
  cpc: number | null;
  competition: number | null;
  /** 0–100 Labs keyword difficulty. */
  difficulty: number | null;
  /** Labs main intent when present (informational / commercial / transactional / navigational). */
  intent: string | null;
  rankGroup: number | null;
  rankAbsolute: number | null;
  etv: number | null;
  url: string | null;
}

export interface DomainOverview {
  target: string;
  organicEtv: number | null;
  organicCount: number | null;
  organicPos1: number | null;
  organicPos2_3: number | null;
  organicPos4_10: number | null;
  organicPos11_20: number | null;
  organicPos21_50: number | null;
  organicPos51_100: number | null;
}

export interface DomainCompetitor {
  domain: string;
  avgPosition: number | null;
  sumPosition: number | null;
  intersections: number | null;
  fullDomainMetricsOrganicEtv: number | null;
  fullDomainMetricsOrganicCount: number | null;
}

function firstResult<T>(resp: DfsTaskResponse<T>): T | null {
  const task = resp.tasks?.[0];
  if (!task) return null;
  if (task.status_code !== 20000) {
    throw new Error(`DataForSEO task: ${task.status_message} (${task.status_code})`);
  }
  return task.result?.[0] ?? null;
}

/**
 * Keywords a domain ranks for (organic), ordered by search volume desc.
 */
export async function getRankedKeywords(
  target: string,
  opts: {
    limit?: number;
    locationCode?: number;
    languageCode?: string;
    /** Request-side keyword regex (DataForSEO `regex` filter) so big domains return category rows, not 150 gift-card queries. */
    keywordRegex?: string;
    /** Narrower than hostname+subdomains. Default is no extra filter (Labs default). */
    research?: ResearchTarget;
    force?: boolean;
    verbose?: boolean;
    onCacheHit?: () => void;
  } = {},
): Promise<{ keywords: RankedKeyword[]; totalCount: number; cost: number }> {
  const domain = stripWww(target.replace(/^https?:\/\//, '').split('/')[0]);
  const limit = opts.limit ?? 50;
  const location_code = opts.locationCode ?? DFS_LOCATION_US;
  const language_code = opts.languageCode ?? DFS_LANG_EN;
  const extraFilters = opts.research ? rankedKeywordsScopeFilters(opts.research) : [];

  const resp = await rankedKeywordsRequest(domain, {
    ...opts,
    limit,
    location_code,
    language_code,
    extraFilters,
  });

  const result = firstResult(resp);
  const keywords: RankedKeyword[] = (result?.items || []).map((it) => {
    const serp = it.ranked_serp_element?.serp_item;
    const kd =
      it.keyword_data?.keyword_properties?.keyword_difficulty ??
      it.keyword_data?.keyword_info?.keyword_difficulty ??
      null;
    return {
      keyword: it.keyword_data?.keyword || '',
      searchVolume: it.keyword_data?.keyword_info?.search_volume ?? null,
      cpc: it.keyword_data?.keyword_info?.cpc ?? null,
      competition: it.keyword_data?.keyword_info?.competition ?? null,
      difficulty: kd,
      intent: it.keyword_data?.search_intent_info?.main_intent ?? null,
      rankGroup: serp?.rank_group ?? null,
      rankAbsolute: serp?.rank_absolute ?? null,
      etv: serp?.etv ?? null,
      url: serp?.url ?? serp?.relative_url ?? null,
    };
  });
  return { keywords, totalCount: result?.total_count ?? keywords.length, cost: resp.cost ?? 0 };
}

type RankedKeywordsResponse = DfsTaskResponse<{
  total_count?: number;
  items?: Array<{
    keyword_data?: {
      keyword?: string;
      keyword_info?: { search_volume?: number; cpc?: number; competition?: number; keyword_difficulty?: number };
      keyword_properties?: { keyword_difficulty?: number };
      search_intent_info?: { main_intent?: string };
    };
    ranked_serp_element?: {
      serp_item?: { rank_group?: number; rank_absolute?: number; etv?: number; url?: string; relative_url?: string };
    };
  }>;
}>;

/**
 * With `keywordRegex` the request filters server-side; if DataForSEO rejects
 * the filter syntax the call is retried without it so a pull never fails on
 * the optimisation.
 */
async function rankedKeywordsRequest(
  domain: string,
  opts: {
    limit: number;
    location_code: number;
    language_code: string;
    keywordRegex?: string;
    extraFilters?: unknown[];
    force?: boolean;
    verbose?: boolean;
    onCacheHit?: () => void;
  },
): Promise<RankedKeywordsResponse> {
  const task = (withRegex: boolean) => ({
    target: domain,
    location_code: opts.location_code,
    language_code: opts.language_code,
    limit: opts.limit,
    item_types: ['organic'],
    order_by: ['keyword_data.keyword_info.search_volume,desc'],
    filters: andFilterClauses([
      ['keyword_data.keyword_info.search_volume', '>', 0],
      withRegex && opts.keywordRegex ? ['keyword_data.keyword', 'regex', opts.keywordRegex] : null,
      ...(opts.extraFilters ?? []),
    ]),
  });
  try {
    return await dataForSeoPost('/dataforseo_labs/google/ranked_keywords/live', [task(true)], opts);
  } catch (err: any) {
    if (!opts.keywordRegex) throw err;
    if (opts.verbose) console.log(`    DataForSEO rejected the keyword regex filter (${String(err?.message).slice(0, 80)}) — retrying without it`);
    return dataForSeoPost('/dataforseo_labs/google/ranked_keywords/live', [task(false)], opts);
  }
}

/**
 * High-level organic metrics for a domain.
 */
export async function getDomainRankOverview(
  target: string,
  opts: {
    locationCode?: number;
    languageCode?: string;
    force?: boolean;
    verbose?: boolean;
    onCacheHit?: () => void;
  } = {},
): Promise<{ overview: DomainOverview | null; cost: number }> {
  const domain = target.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
  const resp = await dataForSeoPost<{
    items?: Array<{
      metrics?: {
        organic?: {
          etv?: number;
          count?: number;
          pos_1?: number;
          pos_2_3?: number;
          pos_4_10?: number;
          pos_11_20?: number;
          pos_21_50?: number;
          pos_51_100?: number;
        };
      };
    }>;
  }>(
    '/dataforseo_labs/google/domain_rank_overview/live',
    [
      {
        target: domain,
        location_code: opts.locationCode ?? DFS_LOCATION_US,
        language_code: opts.languageCode ?? DFS_LANG_EN,
      },
    ],
    opts,
  );

  const result = firstResult(resp);
  const m = result?.items?.[0]?.metrics?.organic;
  if (!m) return { overview: null, cost: resp.cost ?? 0 };

  return {
    overview: {
      target: domain,
      organicEtv: m.etv ?? null,
      organicCount: m.count ?? null,
      organicPos1: m.pos_1 ?? null,
      organicPos2_3: m.pos_2_3 ?? null,
      organicPos4_10: m.pos_4_10 ?? null,
      organicPos11_20: m.pos_11_20 ?? null,
      organicPos21_50: m.pos_21_50 ?? null,
      organicPos51_100: m.pos_51_100 ?? null,
    },
    cost: resp.cost ?? 0,
  };
}

/**
 * Domains that compete with `target` in organic search (shared keywords).
 */
export async function getDomainCompetitors(
  target: string,
  opts: {
    limit?: number;
    locationCode?: number;
    languageCode?: string;
    force?: boolean;
    verbose?: boolean;
    onCacheHit?: () => void;
  } = {},
): Promise<{ competitors: DomainCompetitor[]; cost: number }> {
  const domain = target.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
  const resp = await dataForSeoPost<{
    items?: Array<{
      domain?: string;
      avg_position?: number;
      sum_position?: number;
      intersections?: number;
      full_domain_metrics?: {
        organic?: { etv?: number; count?: number };
      };
    }>;
  }>(
    '/dataforseo_labs/google/competitors_domain/live',
    [
      {
        target: domain,
        location_code: opts.locationCode ?? DFS_LOCATION_US,
        language_code: opts.languageCode ?? DFS_LANG_EN,
        limit: opts.limit ?? 20,
      },
    ],
    opts,
  );

  const result = firstResult(resp);
  const competitors: DomainCompetitor[] = (result?.items || []).map((it) => ({
    domain: it.domain || '',
    avgPosition: it.avg_position ?? null,
    sumPosition: it.sum_position ?? null,
    intersections: it.intersections ?? null,
    fullDomainMetricsOrganicEtv: it.full_domain_metrics?.organic?.etv ?? null,
    fullDomainMetricsOrganicCount: it.full_domain_metrics?.organic?.count ?? null,
  }));

  return { competitors, cost: resp.cost ?? 0 };
}

// ── Keyword metrics / suggestions / SERP / backlinks ───────────────────

export interface KeywordOverview {
  keyword: string;
  searchVolume: number | null;
  cpc: number | null;
  competition: number | null;
  difficulty: number | null;
  intent: string | null;
}

export interface OrganicSerpItem {
  type: string;
  rankGroup: number | null;
  rankAbsolute: number | null;
  domain: string;
  url: string;
  title: string;
}

export interface BacklinkSummary {
  target: string;
  rank: number | null;
  backlinks: number | null;
  referringDomains: number | null;
  referringMainDomains: number | null;
}

/** keywords/difficulty and keywords/search-intent take up to 700 keywords; search-volume 1000. */
const OVERVIEW_CHUNK = 700;

/** Google Ads rejects a keyword over 80 characters or 10 words, so those go without volume. */
const adsAccepts = (k: string) => k.length <= 80 && k.split(/\s+/).length <= 10;

type VolumeRow = { keyword?: string; search_volume?: number | null; cpc?: number | null; competition_index?: number | null };
type DifficultyRow = { keyword?: string; keyword_difficulty?: number | null };
type IntentRow = { keyword?: string; keyword_intent?: { label?: string } | null };

/** The rows of one capability's envelope, or null when that call failed. */
function overviewRows<R>(r: { data?: unknown; error?: { message: string } } | undefined, nested: boolean): R[] | null {
  if (!r || r.error) return null;
  const env = asEnvelope<any>(r.data);
  if (envelopeError(env, 'keywords')) return null;
  const result = env.tasks?.[0]?.result ?? [];
  return (nested ? (result[0]?.items ?? []) : result) as R[];
}

/**
 * Bulk volume / KD / intent for known keywords. Labs keyword_overview has no Firecrawl twin, so each chunk
 * is three calls in ONE request: keywords/search-volume (Google Ads: search_volume, cpc, competition_index),
 * keywords/difficulty and keywords/search-intent, merged by keyword. Sort the input for a stable cache key.
 *
 * `competition` is Google Ads competition_index (0–100) scaled to 0–1, the range the Labs field had (and
 * that getRankedKeywords / getKeywordSuggestions still return). Keywords Google Ads returns no row for
 * keep their KD/intent with null volume/cpc/competition. `cost` is Firecrawl credits.
 */
export async function getKeywordOverview(
  keywords: string[],
  opts: {
    locationCode?: number;
    languageCode?: string;
    force?: boolean;
    verbose?: boolean;
    onCacheHit?: () => void;
  } = {},
): Promise<{ items: KeywordOverview[]; cost: number }> {
  const unique = [...new Set(keywords.map((k) => k.trim()).filter(Boolean))];
  unique.sort((a, b) => a.localeCompare(b));
  if (unique.length === 0) return { items: [], cost: 0 };
  if (!isDataForSeoConfigured()) {
    throw new Error('FIRECRAWL_API_KEY is not set (DataForSEO data goes through Firecrawl)');
  }

  const location_code = opts.locationCode ?? DFS_LOCATION_US;
  const language_code = opts.languageCode ?? DFS_LANG_EN;
  const items: KeywordOverview[] = [];
  let cost = 0;
  for (let i = 0; i < unique.length; i += OVERVIEW_CHUNK) {
    const chunk = unique.slice(i, i + OVERVIEW_CHUNK);
    const forAds = chunk.filter(adsAccepts);
    const calls: AlexandriaCall[] = [
      ...(forAds.length
        ? [{ provider: 'dataforseo', capability: 'keywords/search-volume', options: { keywords: forAds, location_code, language_code } }]
        : []),
      { provider: 'dataforseo', capability: 'keywords/difficulty', options: { keywords: chunk, location_code, language_code } },
      // search-intent takes no location or language.
      { provider: 'dataforseo', capability: 'keywords/search-intent', options: { keywords: chunk } },
    ];
    const chunkCost = calls.reduce((s, c) => s + creditsFor(c), 0);
    let hit = false;
    const merged = await withIntelCache(
      'alexandria',
      { keywordOverview: calls },
      async () => {
        const results = await alexandria(calls);
        const byCap = new Map(results.map((r) => [r.capability, r]));
        const vol = forAds.length ? overviewRows<VolumeRow>(byCap.get('keywords/search-volume'), false) : [];
        const kd = overviewRows<DifficultyRow>(byCap.get('keywords/difficulty'), true);
        const intent = overviewRows<IntentRow>(byCap.get('keywords/search-intent'), true);
        if (vol == null && kd == null && intent == null) {
          const e = results.find((r) => r.error)?.error;
          throw new Error(`DataForSEO keyword overview: ${e?.message ?? 'every call failed'}`);
        }
        if (opts.verbose) {
          for (const r of results) if (r.error) console.log(`    ${r.capability} failed: ${r.error.message.slice(0, 120)}`);
        }
        return { complete: vol != null && kd != null && intent != null, rows: mergeOverview(chunk, vol ?? [], kd ?? [], intent ?? []) };
      },
      {
        force: opts.force,
        // A chunk with a failed call is not cached, so the next run fills the gap.
        cacheIf: (v) => v.complete,
        onHit: () => {
          hit = true;
          opts.onCacheHit?.();
          if (opts.verbose) console.log(`    [cache hit] DataForSEO keyword overview (${chunk.length})`);
        },
        onMiss: () => {
          if (opts.verbose) console.log(`    [cache miss] DataForSEO keyword overview (${chunk.length}, ${chunkCost} credits)`);
        },
      },
    );
    if (!hit) cost += chunkCost;
    items.push(...merged.rows);
  }
  return { items, cost };
}

/** One row per requested keyword that any of the three calls knew, in request order. */
export function mergeOverview(chunk: string[], vol: VolumeRow[], kd: DifficultyRow[], intent: IntentRow[]): KeywordOverview[] {
  const key = (k: string | undefined) => (k ?? '').trim().toLowerCase();
  const v = new Map(vol.map((r) => [key(r.keyword), r]));
  const d = new Map(kd.map((r) => [key(r.keyword), r]));
  const n = new Map(intent.map((r) => [key(r.keyword), r]));
  const out: KeywordOverview[] = [];
  for (const k of chunk) {
    const vr = v.get(key(k));
    const dr = d.get(key(k));
    const ir = n.get(key(k));
    if (!vr && !dr && !ir) continue;
    out.push({
      keyword: k,
      searchVolume: vr?.search_volume ?? null,
      cpc: vr?.cpc ?? null,
      competition: vr?.competition_index != null ? vr.competition_index / 100 : null,
      difficulty: dr?.keyword_difficulty ?? null,
      intent: ir?.keyword_intent?.label ?? null,
    });
  }
  return out;
}

/** Long-tail queries that contain the seed (Labs keyword_suggestions). */
export async function getKeywordSuggestions(
  seed: string,
  opts: {
    limit?: number;
    locationCode?: number;
    languageCode?: string;
    force?: boolean;
    verbose?: boolean;
    onCacheHit?: () => void;
  } = {},
): Promise<{ items: KeywordOverview[]; cost: number }> {
  const resp = await dataForSeoPost<{
    items?: Array<{
      keyword?: string;
      keyword_info?: { search_volume?: number; cpc?: number; competition?: number };
      keyword_properties?: { keyword_difficulty?: number };
      search_intent_info?: { main_intent?: string };
    }>;
  }>(
    '/dataforseo_labs/google/keyword_suggestions/live',
    [
      {
        keyword: seed,
        location_code: opts.locationCode ?? DFS_LOCATION_US,
        language_code: opts.languageCode ?? DFS_LANG_EN,
        limit: opts.limit ?? 50,
        include_seed_keyword: true,
        include_serp_info: false,
      },
    ],
    opts,
  );
  const result = firstResult(resp);
  const items: KeywordOverview[] = (result?.items ?? []).map((it) => ({
    keyword: it.keyword || '',
    searchVolume: it.keyword_info?.search_volume ?? null,
    cpc: it.keyword_info?.cpc ?? null,
    competition: it.keyword_info?.competition ?? null,
    difficulty: it.keyword_properties?.keyword_difficulty ?? null,
    intent: it.search_intent_info?.main_intent ?? null,
  }));
  return { items, cost: resp.cost ?? 0 };
}

/**
 * Live Google organic SERP (first page by default). Cached 24h unless `cacheTtlHours` is set —
 * rank tracking wants fresher data than Labs keyword pulls.
 */
export async function getOrganicSerp(
  keyword: string,
  opts: {
    depth?: number;
    locationCode?: number;
    languageCode?: string;
    force?: boolean;
    verbose?: boolean;
    cacheTtlHours?: number;
    onCacheHit?: () => void;
  } = {},
): Promise<{ items: OrganicSerpItem[]; cost: number }> {
  const depth = opts.depth ?? 10;
  const resp = await dataForSeoPost<{
    items?: Array<{
      type?: string;
      rank_group?: number;
      rank_absolute?: number;
      domain?: string;
      url?: string;
      title?: string;
    }>;
  }>(
    '/serp/google/organic/live/regular',
    [
      {
        keyword,
        location_code: opts.locationCode ?? DFS_LOCATION_US,
        language_code: opts.languageCode ?? DFS_LANG_EN,
        depth,
      },
    ],
    { ...opts, cacheTtlHours: opts.cacheTtlHours ?? 24 },
  );
  const result = firstResult(resp);
  const items: OrganicSerpItem[] = (result?.items ?? []).map((it) => ({
    type: it.type || 'organic',
    rankGroup: it.rank_group ?? null,
    rankAbsolute: it.rank_absolute ?? null,
    domain: it.domain || '',
    url: it.url || '',
    title: it.title || '',
  }));
  return { items, cost: resp.cost ?? 0 };
}

export function findDomainRank(
  items: OrganicSerpItem[],
  hostname: string,
): { rank: number; url: string; title: string } | null {
  const want = stripWww(hostname);
  for (const it of items) {
    if (it.type && it.type !== 'organic' && it.type !== 'featured_snippet') continue;
    const host = stripWww(it.domain || '');
    if (host === want || host.endsWith(`.${want}`)) {
      const rank = it.rankAbsolute ?? it.rankGroup;
      if (rank == null) continue;
      return { rank, url: it.url, title: it.title };
    }
  }
  return null;
}

export async function getBacklinksSummary(
  target: string,
  opts: {
    includeSubdomains?: boolean;
    force?: boolean;
    verbose?: boolean;
    onCacheHit?: () => void;
  } = {},
): Promise<{ summary: BacklinkSummary | null; cost: number }> {
  const domain = stripWww(target.replace(/^https?:\/\//, '').split('/')[0]);
  type Summary = {
    target?: string;
    rank?: number;
    backlinks?: number;
    referring_domains?: number;
    referring_main_domains?: number;
  };
  const resp = await dataForSeoPost<Summary & { items?: Summary[] }>(
    '/backlinks/summary/live',
    [
      {
        target: domain,
        include_subdomains: opts.includeSubdomains ?? true,
      },
    ],
    opts,
  );
  const result = firstResult(resp);
  // tasks[0].result[0] is the summary itself (per the contract); older shapes nested it under items.
  const it = result?.items?.[0] ?? (result && result.target != null ? result : undefined);
  if (!it) return { summary: null, cost: resp.cost ?? 0 };
  return {
    summary: {
      target: it.target || domain,
      rank: it.rank ?? null,
      backlinks: it.backlinks ?? null,
      referringDomains: it.referring_domains ?? null,
      referringMainDomains: it.referring_main_domains ?? null,
    },
    cost: resp.cost ?? 0,
  };
}

/** One source Google linked from an AI Overview. */
export interface AiOverviewReference {
  url: string;
  domain: string;
  title: string;
  source?: string;
}

export interface AiOverviewResult {
  /** False when Google served no AI Overview for this query — not an error. */
  present: boolean;
  /** Rendered overview text (markdown when Cloro supplies it, else plain text). */
  markdown: string;
  references: AiOverviewReference[];
  /** Always false through Cloro; kept for snapshots written by the old DataForSEO path. */
  asynchronous: boolean;
  cost: number;
}

/**
 * Read the AI Overview out of a Cloro Google result (`result.aioverview`: text, sources, citationPills).
 * Exported so the parser can be tested without spending credits. Cloro returns the cited pages' real URLs
 * (checked 2026-12-20: 52 links, no google.com redirects), so no link resolving is needed.
 */
export function parseCloroAiOverview(result: unknown, cost = 0): AiOverviewResult {
  const r = ((result as { result?: unknown })?.result ?? result) as Record<string, any> | null;
  const aio = r?.aioverview as Record<string, any> | undefined;
  if (!aio || (!aio.text && !aio.markdown && !aio.sources?.length)) {
    return { present: false, markdown: '', references: [], asynchronous: false, cost };
  }
  const seen = new Set<string>();
  const references: AiOverviewReference[] = [];
  for (const s of [...(Array.isArray(aio.sources) ? aio.sources : []), ...(Array.isArray(aio.citationPills) ? aio.citationPills : [])]) {
    const url = String(s?.url ?? s?.link ?? '').trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    references.push({
      url,
      domain: stripWww(String(s?.domain ?? hostnameOfUrl(url) ?? '')),
      title: String(s?.label ?? s?.title ?? ''),
      source: s?.source ? String(s.source) : undefined,
    });
  }
  const markdown = String(aio.markdown ?? aio.text ?? '');
  return { present: true, markdown, references, asynchronous: false, cost };
}

/** The Cloro call behind getAiOverview: one Google results page with the AI Overview add-on (5 + 2 credits). */
export function aiOverviewCall(keyword: string, opts: { gl?: string; hl?: string; device?: 'desktop' | 'mobile' } = {}): AlexandriaCall {
  return {
    provider: 'cloro',
    capability: 'search/google',
    options: { query: keyword, gl: (opts.gl ?? 'US').toUpperCase(), hl: opts.hl ?? DFS_LANG_EN, device: opts.device ?? 'desktop', include: { aioverview: { markdown: true } } },
  };
}

/**
 * Google AI Overview for one query, with the sources it linked.
 *
 * This is the surface an ordinary searcher meets without opting in to any AI
 * product, and it is scored separately from the chat engines — being named in
 * an AI Overview is not the same event as being named in a ChatGPT answer.
 *
 * Through Firecrawl (cloro search/google with include.aioverview, 7 credits). `present: false` means Google
 * showed no overview, which is a real observation about the query. Callers must not fold it in with "we were
 * not mentioned". Cached 24 hours: overviews change day to day.
 */
export async function getAiOverview(
  keyword: string,
  opts: {
    gl?: string;
    hl?: string;
    device?: 'desktop' | 'mobile';
    force?: boolean;
    verbose?: boolean;
    cacheTtlHours?: number;
    onCacheHit?: () => void;
  } = {},
): Promise<AiOverviewResult> {
  const call = aiOverviewCall(keyword, opts);
  const data = await alexandriaOne(call, { ...opts, cacheTtlHours: opts.cacheTtlHours ?? 24 });
  return parseCloroAiOverview(data, creditsFor(call));
}

function hostnameOfUrl(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}
