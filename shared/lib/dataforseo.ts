/**
 * DataForSEO API v3 client — keyword + competitor organic intelligence.
 * Auth: Basic (DATAFORSEO_LOGIN:DATAFORSEO_PASSWORD)
 * Docs: https://docs.dataforseo.com/v3/
 *
 * Responses are cached in intel-cache (default 7d) to avoid re-spend.
 */

import { optional } from '../config.js';
import { withIntelCache } from './intel-cache.js';
import { findGoogleGotoLinks, isGoogleGoto, resolveGoogleGotoLinks } from './google-goto.js';
import {
  andFilterClauses,
  rankedKeywordsScopeFilters,
  stripWww,
  type ResearchTarget,
} from './dataforseo-scope.js';

export type { ResearchScope, ResearchTarget } from './dataforseo-scope.js';
export { parseResearchTarget, rankedKeywordsScopeFilters } from './dataforseo-scope.js';

const BASE = 'https://api.dataforseo.com/v3';

/** US Google location */
export const DFS_LOCATION_US = 2840;
export const DFS_LANG_EN = 'en';

export function isDataForSeoConfigured(): boolean {
  return !!(optional('DATAFORSEO_LOGIN', '') && optional('DATAFORSEO_PASSWORD', ''));
}

function authHeader(): string {
  const login = optional('DATAFORSEO_LOGIN', '');
  const password = optional('DATAFORSEO_PASSWORD', '');
  if (!login || !password) {
    throw new Error('DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD must be set in .env');
  }
  return `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`;
}

export interface DfsTaskResponse<T = unknown> {
  version: string;
  status_code: number;
  status_message: string;
  time: string;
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

export async function dataForSeoPost<T = unknown>(
  path: string,
  tasks: Record<string, unknown>[],
  opts: { force?: boolean; cacheTtlHours?: number; verbose?: boolean; onCacheHit?: () => void } = {},
): Promise<DfsTaskResponse<T>> {
  if (!isDataForSeoConfigured()) {
    throw new Error('DataForSEO not configured');
  }

  return withIntelCache(
    'dataforseo',
    { path, tasks },
    async () => {
      const res = await fetch(`${BASE}${path}`, {
        method: 'POST',
        headers: {
          Authorization: authHeader(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(tasks),
      });
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`DataForSEO ${path} HTTP ${res.status}: ${body.slice(0, 300)}`);
      }
      const json = (await res.json()) as DfsTaskResponse<T>;
      if (json.status_code !== 20000) {
        throw new Error(
          `DataForSEO ${path}: ${json.status_message} (code ${json.status_code})`,
        );
      }
      // A task-level error inside a 20000 envelope used to be cached for 7 days.
      const failed = (json.tasks ?? []).find((t) => t.status_code !== 20000);
      if (failed) {
        throw new Error(`DataForSEO task ${path}: ${failed.status_message} (${failed.status_code})`);
      }
      return json;
    },
    {
      force: opts.force,
      ttlHours: opts.cacheTtlHours ?? 24 * 7,
      onHit: () => {
        opts.onCacheHit?.();
        if (opts.verbose) console.log(`    [cache hit] DataForSEO ${path}`);
      },
      onMiss: () => {
        if (opts.verbose) console.log(`    [cache miss] DataForSEO ${path}`);
      },
    },
  );
}

/** Lightweight auth + balance probe */
export async function probeDataForSeo(): Promise<{
  login?: string;
  money?: number;
}> {
  const res = await fetch(`${BASE}/appendix/user_data`, {
    method: 'GET',
    headers: { Authorization: authHeader() },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`DataForSEO auth failed (${res.status}): ${body.slice(0, 200)}`);
  }
  const json = (await res.json()) as {
    status_code: number;
    status_message: string;
    tasks?: Array<{
      result?: Array<{ login?: string; money?: number | string }>;
    }>;
  };
  if (json.status_code !== 20000) {
    throw new Error(json.status_message || 'DataForSEO probe failed');
  }
  const row = json.tasks?.[0]?.result?.[0];
  const moneyRaw = row?.money;
  const money =
    typeof moneyRaw === 'number'
      ? moneyRaw
      : typeof moneyRaw === 'string'
        ? Number(moneyRaw)
        : undefined;
  return {
    login: row?.login,
    money: money != null && Number.isFinite(money) ? money : undefined,
  };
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

const OVERVIEW_CHUNK = 100;

/**
 * Bulk volume / KD / intent for known keywords (up to 700 per Labs call;
 * we chunk at 100). Sort the input for a stable cache key.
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

  const items: KeywordOverview[] = [];
  let cost = 0;
  for (let i = 0; i < unique.length; i += OVERVIEW_CHUNK) {
    const chunk = unique.slice(i, i + OVERVIEW_CHUNK);
    const resp = await dataForSeoPost<{
      items?: Array<{
        keyword?: string;
        keyword_info?: { search_volume?: number; cpc?: number; competition?: number };
        keyword_properties?: { keyword_difficulty?: number };
        search_intent_info?: { main_intent?: string };
      }>;
    }>(
      '/dataforseo_labs/google/keyword_overview/live',
      [
        {
          keywords: chunk,
          location_code: opts.locationCode ?? DFS_LOCATION_US,
          language_code: opts.languageCode ?? DFS_LANG_EN,
        },
      ],
      opts,
    );
    cost += resp.cost ?? 0;
    const result = firstResult(resp);
    for (const it of result?.items ?? []) {
      items.push({
        keyword: it.keyword || '',
        searchVolume: it.keyword_info?.search_volume ?? null,
        cpc: it.keyword_info?.cpc ?? null,
        competition: it.keyword_info?.competition ?? null,
        difficulty: it.keyword_properties?.keyword_difficulty ?? null,
        intent: it.search_intent_info?.main_intent ?? null,
      });
    }
  }
  return { items, cost };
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
  const resp = await dataForSeoPost<{
    items?: Array<{
      target?: string;
      rank?: number;
      backlinks?: number;
      referring_domains?: number;
      referring_main_domains?: number;
    }>;
  }>(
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
  const it = result?.items?.[0];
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
  /** Empty when the link is a Google redirect we could not follow and `source` is a name, not a domain. */
  domain: string;
  title: string;
  source?: string;
}

export interface AiOverviewResult {
  /** False when Google served no AI Overview for this query — not an error. */
  present: boolean;
  /** Rendered overview text (markdown when DataForSEO supplies it). */
  markdown: string;
  references: AiOverviewReference[];
  /** DataForSEO fetched the overview through a second async call. */
  asynchronous: boolean;
  cost: number;
}

/**
 * Pull the AI Overview (if any) out of a DataForSEO organic `items` list.
 * Exported so the parser can be tested without spending API credits.
 */
export function parseAiOverviewItems(
  items: Array<Record<string, unknown>> | null | undefined,
  cost = 0,
): AiOverviewResult {
  const aio = (items ?? []).find((it) => it?.type === 'ai_overview') as Record<string, any> | undefined;
  if (!aio) {
    return { present: false, markdown: '', references: [], asynchronous: false, cost };
  }

  // References live on the parent item, and older shapes nest them per
  // component — collect both and de-duplicate by URL.
  const raw: Array<Record<string, any>> = [
    ...(Array.isArray(aio.references) ? aio.references : []),
    ...(Array.isArray(aio.items)
      ? aio.items.flatMap((c: Record<string, any>) => (Array.isArray(c?.references) ? c.references : []))
      : []),
  ];

  const seen = new Set<string>();
  const references: AiOverviewReference[] = [];
  for (const r of raw) {
    const url = String(r?.url ?? '').trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    references.push({
      url,
      // Behind a goto link DataForSEO reports `google.com`, which is never the source.
      domain: isGoogleGoto(url)
        ? domainFromSource(r?.source)
        : stripWww(String(r?.domain ?? hostnameOfUrl(url) ?? '')),
      title: String(r?.title ?? ''),
      source: r?.source ? String(r.source) : undefined,
    });
  }

  const markdown =
    typeof aio.markdown === 'string' && aio.markdown.trim()
      ? aio.markdown
      : (Array.isArray(aio.items) ? aio.items : [])
          .map((c: Record<string, any>) => String(c?.text ?? ''))
          .filter(Boolean)
          .join('\n\n');

  return {
    present: true,
    markdown,
    references,
    asynchronous: aio.asynchronous_ai_overview === true,
    cost,
  };
}

/** `source` is sometimes a domain ("finder.com") and sometimes a name ("NerdWallet"). */
function domainFromSource(source: unknown): string {
  const s = String(source ?? '').trim().toLowerCase();
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(s) ? stripWww(s) : '';
}

/**
 * Swap Google's goto links for the pages behind them, in the references and in
 * the overview text, so every caller sees real URLs and domains.
 */
export async function resolveAiOverviewLinks(
  aio: AiOverviewResult,
  fetchImpl: typeof fetch = fetch,
): Promise<AiOverviewResult> {
  const links = [...aio.references.map((r) => r.url).filter(isGoogleGoto), ...findGoogleGotoLinks(aio.markdown)];
  if (links.length === 0) return aio;

  const resolved = await resolveGoogleGotoLinks(links, fetchImpl);
  const seen = new Set<string>();
  const references: AiOverviewReference[] = [];
  for (const r of aio.references) {
    const url = resolved.get(r.url) ?? r.url;
    if (seen.has(url)) continue;
    seen.add(url);
    references.push(url === r.url ? r : { ...r, url, domain: stripWww(hostnameOfUrl(url) ?? '') });
  }
  const missed = references.filter((r) => isGoogleGoto(r.url)).length;
  if (missed > 0) {
    console.warn(`    AI Overview: ${missed} of ${references.length} source links could not be followed; those are matched by source name only.`);
  }

  let markdown = aio.markdown;
  for (const [from, to] of resolved) markdown = markdown.split(from).join(to);
  return { ...aio, references, markdown };
}

/**
 * Google AI Overview for one query, with the sources it linked.
 *
 * This is the surface an ordinary searcher meets without opting in to any AI
 * product, and it is scored separately from the chat engines — being named in
 * an AI Overview is not the same event as being named in a ChatGPT answer.
 *
 * `load_async_ai_overview` is REQUIRED: without it the `ai_overview` item comes
 * back as a stub with no content and no references. Serper is not an
 * alternative — its `/search` returns no `aiOverview` key at all for queries
 * that DataForSEO shows carrying one at rank 1 (measured 0/8, 2026-09-08).
 *
 * `present: false` means Google showed no overview, which is a real observation
 * about the query. Callers must not fold it in with "we were not mentioned".
 */
export async function getAiOverview(
  keyword: string,
  opts: {
    locationCode?: number;
    languageCode?: string;
    device?: 'desktop' | 'mobile';
    force?: boolean;
    verbose?: boolean;
    cacheTtlHours?: number;
    onCacheHit?: () => void;
  } = {},
): Promise<AiOverviewResult> {
  const resp = await dataForSeoPost<{
    items?: Array<Record<string, any>>;
  }>(
    '/serp/google/organic/live/advanced',
    [
      {
        keyword,
        location_code: opts.locationCode ?? DFS_LOCATION_US,
        language_code: opts.languageCode ?? DFS_LANG_EN,
        device: opts.device ?? 'desktop',
        depth: 20,
        load_async_ai_overview: true,
      },
    ],
    { ...opts, cacheTtlHours: opts.cacheTtlHours ?? 24 },
  );

  const result = firstResult(resp);
  return resolveAiOverviewLinks(parseAiOverviewItems(result?.items, resp.cost ?? 0));
}

function hostnameOfUrl(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}
