import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useAlexandriaFetch } from '../alexandria.js';
import { clearIntelCache } from '../intel-cache.js';
import {
  getAiOverview,
  getBacklinksSummary,
  getDomainCompetitors,
  getDomainRankOverview,
  getKeywordOverview,
  getKeywordSuggestions,
  getOrganicSerp,
  getRankedKeywords,
  isDataForSeoConfigured,
  parseCloroAiOverview,
  aiOverviewCall,
  toAlexandriaOptions,
} from '../dataforseo.js';

// Never touch the real store of paid responses.
const TMP = mkdtempSync(join(tmpdir(), 'dataforseo-test-'));
process.env.INTEL_CACHE_DIR = TMP;

/** The DataForSEO envelope the Alexandria capabilities return. */
const envelope = (result: unknown[], status = 20000) => ({
  status_code: 20000,
  status_message: 'Ok.',
  cost: 0.05,
  tasks: [{ id: 't', status_code: status, status_message: status === 20000 ? 'Ok.' : 'Invalid Field', result }],
});

let sent: any[] = [];
let responses: Record<string, unknown> = {};
const saved = { key: process.env.FIRECRAWL_API_KEY, login: process.env.DATAFORSEO_LOGIN, pw: process.env.DATAFORSEO_PASSWORD };

beforeEach(() => {
  process.env.FIRECRAWL_API_KEY = 'test-key';
  process.env.DATAFORSEO_LOGIN = '';
  process.env.DATAFORSEO_PASSWORD = '';
  clearIntelCache({ all: true });
  sent = [];
  responses = {};
  useAlexandriaFetch(async (body: any) => {
    sent.push(...body.alexandria);
    return {
      status: 200,
      json: {
        data: {
          alexandria: body.alexandria.map((c: any) => {
            const r = responses[c.capability];
            return r instanceof Error ? { error: { message: r.message } } : { data: r };
          }),
        },
      },
    };
  });
});
afterEach(() => {
  useAlexandriaFetch();
  vi.unstubAllGlobals();
});
afterAll(() => {
  process.env.FIRECRAWL_API_KEY = saved.key;
  process.env.DATAFORSEO_LOGIN = saved.login;
  process.env.DATAFORSEO_PASSWORD = saved.pw;
  rmSync(TMP, { recursive: true, force: true });
});

describe('configuration', () => {
  it('runs on the Firecrawl key alone', () => {
    expect(isDataForSeoConfigured()).toBe(true);
    process.env.FIRECRAWL_API_KEY = '';
    expect(isDataForSeoConfigured()).toBe(false);
  });

  it('sends filters as a JSON string and caps limit and depth to the contracts', () => {
    expect(toAlexandriaOptions({ filters: [['a', '>', 0]], limit: 1000, depth: 200 })).toEqual({
      filters: '[["a",">",0]]',
      limit: 700,
      depth: 100,
    });
    expect(toAlexandriaOptions({ filters: [] })).toEqual({});
  });
});

describe('Labs and SERP through Alexandria', () => {
  it('maps ranked keywords and prices the call in Firecrawl credits', async () => {
    responses['domains/ranked-keywords'] = envelope([
      {
        total_count: 42,
        items: [
          {
            keyword_data: {
              keyword: 'compact espresso machine',
              keyword_info: { search_volume: 1900, cpc: 1.2, competition: 0.8 },
              keyword_properties: { keyword_difficulty: 31 },
              search_intent_info: { main_intent: 'commercial' },
            },
            ranked_serp_element: { serp_item: { rank_group: 3, rank_absolute: 4, etv: 120, url: 'https://brewline.example/compact' } },
          },
        ],
      },
    ]);
    const r = await getRankedKeywords('https://www.brewline.example/', { keywordRegex: 'espresso' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ provider: 'dataforseo', capability: 'domains/ranked-keywords' });
    expect(sent[0].options.target).toBe('brewline.example');
    expect(typeof sent[0].options.filters).toBe('string');
    expect(JSON.parse(sent[0].options.filters)).toEqual([
      ['keyword_data.keyword_info.search_volume', '>', 0],
      'and',
      ['keyword_data.keyword', 'regex', 'espresso'],
    ]);
    expect(r).toEqual({
      totalCount: 42,
      cost: 6,
      keywords: [
        {
          keyword: 'compact espresso machine',
          searchVolume: 1900,
          cpc: 1.2,
          competition: 0.8,
          difficulty: 31,
          intent: 'commercial',
          rankGroup: 3,
          rankAbsolute: 4,
          etv: 120,
          url: 'https://brewline.example/compact',
        },
      ],
    });

    // Second run is a cache hit: nothing sent.
    let hit = false;
    await getRankedKeywords('brewline.example', { keywordRegex: 'espresso', onCacheHit: () => (hit = true) });
    expect(sent).toHaveLength(1);
    expect(hit).toBe(true);
  });

  it('retries ranked keywords without the regex when the filter is rejected', async () => {
    let n = 0;
    useAlexandriaFetch(async (body: any) => {
      sent.push(...body.alexandria);
      n++;
      return {
        status: 200,
        json: { data: { alexandria: [n === 1 ? { error: { message: 'bad filter' } } : { data: envelope([{ items: [] }]) }] } },
      };
    });
    const r = await getRankedKeywords('brewline.example', { keywordRegex: '(' });
    expect(sent).toHaveLength(2);
    expect(sent[1].options.filters).toBe('["keyword_data.keyword_info.search_volume",">",0]');
    expect(r.keywords).toEqual([]);
  });

  it('throws on a task-level error and does not serve it from the cache next time', async () => {
    responses['domains/overview'] = envelope([], 40501);
    await expect(getDomainRankOverview('steamwell.example')).rejects.toThrow(/Invalid Field/);
    responses['domains/overview'] = envelope([{ items: [{ metrics: { organic: { etv: 900, count: 50, pos_1: 2 } } }] }]);
    const r = await getDomainRankOverview('steamwell.example');
    expect(r.overview).toMatchObject({ target: 'steamwell.example', organicEtv: 900, organicCount: 50, organicPos1: 2 });
    expect(r.cost).toBe(24);
    expect(sent).toHaveLength(2);
  });

  it('maps competitors, suggestions, SERP and backlinks', async () => {
    responses['domains/competitors'] = envelope([
      { items: [{ domain: 'grindhouse.example', avg_position: 8, sum_position: 80, intersections: 10, full_domain_metrics: { organic: { etv: 5, count: 7 } } }] },
    ]);
    responses['keywords/suggestions'] = envelope([
      { items: [{ keyword: 'espresso grinder', keyword_info: { search_volume: 50, cpc: 0.5, competition: 0.3 }, keyword_properties: { keyword_difficulty: 12 } }] },
    ]);
    responses['serp/google-organic'] = envelope([
      { items: [{ type: 'organic', rank_group: 1, rank_absolute: 2, domain: 'www.brewline.example', url: 'https://www.brewline.example/', title: 'Brewline' }] },
    ]);
    responses['backlinks/summary'] = envelope([{ target: 'brewline.example', rank: 210, backlinks: 900, referring_domains: 80, referring_main_domains: 70 }]);

    const c = await getDomainCompetitors('brewline.example', { limit: 5 });
    expect(c).toEqual({
      cost: 24,
      competitors: [
        { domain: 'grindhouse.example', avgPosition: 8, sumPosition: 80, intersections: 10, fullDomainMetricsOrganicEtv: 5, fullDomainMetricsOrganicCount: 7 },
      ],
    });
    const s = await getKeywordSuggestions('espresso');
    expect(s.items[0]).toEqual({ keyword: 'espresso grinder', searchVolume: 50, cpc: 0.5, competition: 0.3, difficulty: 12, intent: null });
    expect(s.cost).toBe(24);
    const serp = await getOrganicSerp('espresso machine', { depth: 20 });
    expect(serp.items[0]).toMatchObject({ rankAbsolute: 2, domain: 'www.brewline.example' });
    expect(serp.cost).toBe(2); // depth 20 = two billed SERP pages
    const b = await getBacklinksSummary('brewline.example');
    expect(b).toEqual({
      cost: 11,
      summary: { target: 'brewline.example', rank: 210, backlinks: 900, referringDomains: 80, referringMainDomains: 70 },
    });

    expect(sent.map((x) => x.capability)).toEqual(['domains/competitors', 'keywords/suggestions', 'serp/google-organic', 'backlinks/summary']);
    expect(sent[0].options).toMatchObject({ target: 'brewline.example', location_code: 2840, language_code: 'en', limit: 5 });
    expect(sent[2].options).toMatchObject({ keyword: 'espresso machine', depth: 20 });
    expect(sent[3].options).toEqual({ target: 'brewline.example', include_subdomains: true });
  });
});

describe('getKeywordOverview', () => {
  it('sends volume, difficulty and intent in one request and merges them by keyword', async () => {
    const fetches: number[] = [];
    useAlexandriaFetch(async (body: any) => {
      fetches.push(body.alexandria.length);
      sent.push(...body.alexandria);
      return {
        status: 200,
        json: {
          data: {
            alexandria: body.alexandria.map((c: any) => ({ data: responses[c.capability] })),
          },
        },
      };
    });
    responses['keywords/search-volume'] = envelope([
      { keyword: 'espresso machine', search_volume: 1000, cpc: 1.5, competition: 'HIGH', competition_index: 80 },
    ]);
    responses['keywords/difficulty'] = envelope([
      { items: [{ keyword: 'espresso machine', keyword_difficulty: 55 }, { keyword: 'steamwell vs brewline', keyword_difficulty: 10 }] },
    ]);
    responses['keywords/search-intent'] = envelope([{ items: [{ keyword: 'espresso machine', keyword_intent: { label: 'commercial', probability: 0.9 } }] }]);

    const r = await getKeywordOverview(['steamwell vs brewline', 'Espresso machine', 'unknown phrase']);
    expect(fetches).toEqual([3]);
    expect(sent.map((c) => c.capability)).toEqual(['keywords/search-volume', 'keywords/difficulty', 'keywords/search-intent']);
    expect(sent[2].options).toEqual({ keywords: ['Espresso machine', 'steamwell vs brewline', 'unknown phrase'] });
    expect(r.cost).toBe(38 + 13 + 13);
    expect(r.items).toEqual([
      { keyword: 'Espresso machine', searchVolume: 1000, cpc: 1.5, competition: 0.8, difficulty: 55, intent: 'commercial' },
      { keyword: 'steamwell vs brewline', searchVolume: null, cpc: null, competition: null, difficulty: 10, intent: null },
    ]);

    // Cached: a rerun sends nothing and costs nothing.
    const again = await getKeywordOverview(['Espresso machine', 'steamwell vs brewline', 'unknown phrase']);
    expect(fetches).toEqual([3]);
    expect(again).toEqual({ items: r.items, cost: 0 });
  });

  it('keeps going when one call fails, and does not cache that chunk', async () => {
    responses['keywords/search-volume'] = new Error('Google Ads unavailable');
    responses['keywords/difficulty'] = envelope([{ items: [{ keyword: 'espresso', keyword_difficulty: 40 }] }]);
    responses['keywords/search-intent'] = envelope([{ items: [] }]);
    const r = await getKeywordOverview(['espresso']);
    expect(r.items).toEqual([{ keyword: 'espresso', searchVolume: null, cpc: null, competition: null, difficulty: 40, intent: null }]);
    await getKeywordOverview(['espresso']);
    expect(sent).toHaveLength(6);
  });

  it('skips Google Ads for keywords it would reject (over 10 words)', async () => {
    responses['keywords/difficulty'] = envelope([{ items: [] }]);
    responses['keywords/search-intent'] = envelope([{ items: [] }]);
    await getKeywordOverview(['one two three four five six seven eight nine ten eleven']);
    expect(sent.map((c) => c.capability)).toEqual(['keywords/difficulty', 'keywords/search-intent']);
  });
});

describe('AI Overview through Cloro', () => {
  // Shape recorded from one real call (2026-12-20), with fictional pages.
  const result = {
    organicResults: [],
    aioverview: {
      text: 'To descale a Brewline Compact, run a citric-acid descaler through the group head...',
      sources: [
        { label: 'How to descale your machine', url: 'https://brewline.example/help/descale', description: '...', position: 1 },
        { label: 'Descaling guide', url: 'https://www.steamwell.example/guides/descale', position: 2 },
      ],
      citationPills: [
        { label: 'How to descale your machine', citationPillId: 1, url: 'https://brewline.example/help/descale', domain: 'brewline.example' },
        { label: 'Video', citationPillId: 2, url: 'https://video.example/watch?v=1', domain: 'video.example' },
      ],
    },
  };
  it('reads text and de-duplicated sources with their domains', () => {
    const aio = parseCloroAiOverview({ result }, 7);
    expect(aio.present).toBe(true);
    expect(aio.markdown).toMatch(/^To descale/);
    expect(aio.references.map((r) => [r.domain, r.title])).toEqual([
      ['brewline.example', 'How to descale your machine'],
      ['steamwell.example', 'Descaling guide'],
      ['video.example', 'Video'],
    ]);
    expect(aio.cost).toBe(7);
  });
  it('reports no overview as not present, not as an error', () => {
    expect(parseCloroAiOverview({ organicResults: [] })).toMatchObject({ present: false, references: [] });
  });
  it('asks for the overview add-on and caches the call', async () => {
    expect(aiOverviewCall('descale espresso machine')).toMatchObject({ provider: 'cloro', capability: 'search/google', options: { gl: 'US', include: { aioverview: { markdown: true } } } });
    let n = 0;
    useAlexandriaFetch(async (body: any) => {
      n++;
      return { status: 200, json: { data: { alexandria: body.alexandria.map(() => ({ data: { result } })) } } };
    });
    const a = await getAiOverview('descale a brewline compact', { force: true });
    const b = await getAiOverview('descale a brewline compact');
    expect(a.references).toHaveLength(3);
    expect(b.present).toBe(true);
    expect(n).toBe(1);
  });
});
