import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { alexandria, alexandriaSpend, creditsFor, estimateCredits, MAX_CALLS, unknownPrices, useAlexandriaFetch } from '../alexandria.js';

const saved = process.env.FIRECRAWL_API_KEY;
beforeEach(() => {
  process.env.FIRECRAWL_API_KEY = 'test-key';
  alexandriaSpend.credits = 0;
  alexandriaSpend.calls = 0;
});
afterEach(() => {
  useAlexandriaFetch();
  if (saved === undefined) delete process.env.FIRECRAWL_API_KEY;
  else process.env.FIRECRAWL_API_KEY = saved;
});

describe('prices', () => {
  it('adds Cloro extras for more pages and the AI Overview', () => {
    expect(creditsFor({ provider: 'cloro', capability: 'search/google', options: { query: 'q' } })).toBe(5);
    expect(creditsFor({ provider: 'cloro', capability: 'search/google', options: { query: 'q', pages: 3, include: { aioverview: true } } })).toBe(11);
    expect(estimateCredits([{ provider: 'dataforseo', capability: 'keywords/search-volume' }, { provider: 'firecrawl-maps', capability: 'businesses/search' }])).toBe(48);
  });
  it('names calls with no known price', () => {
    expect(unknownPrices([{ provider: 'cloro', capability: 'search/google' }, { provider: 'x', capability: 'y' }])).toEqual(['x/y']);
  });
});

describe('alexandria()', () => {
  it('batches by the API limit, keeps order and counts only calls that succeeded', async () => {
    const sizes: number[] = [];
    useAlexandriaFetch(async (body: any) => {
      sizes.push(body.alexandria.length);
      return { status: 200, json: { data: { alexandria: body.alexandria.map((c: any) => (c.options.q === 'bad' ? { error: { message: 'not_found', status: 404 } } : { data: { echo: c.options.q } })) } } };
    });
    const calls = Array.from({ length: MAX_CALLS + 2 }, (_, i) => ({ provider: 'dataforseo', capability: 'serp/google-organic', options: { q: i === 1 ? 'bad' : String(i) } }));
    const out = await alexandria(calls);
    expect(sizes).toEqual([MAX_CALLS, 2]);
    expect(out[0]!.data).toEqual({ echo: '0' });
    expect(out[1]!.error?.message).toBe('not_found');
    expect(out[MAX_CALLS + 1]!.data).toEqual({ echo: String(MAX_CALLS + 1) });
    expect(alexandriaSpend).toEqual({ calls: MAX_CALLS + 1, credits: MAX_CALLS + 1 });
  });
  it('explains a refused key and an empty balance', async () => {
    useAlexandriaFetch(async () => ({ status: 401, json: null }));
    await expect(alexandria([{ provider: 'cloro', capability: 'search/google' }])).rejects.toThrow(/refused the key/);
    useAlexandriaFetch(async () => ({ status: 402, json: null }));
    await expect(alexandria([{ provider: 'cloro', capability: 'search/google' }])).rejects.toThrow(/out of credits/);
  });
  it('refuses to run without a key', async () => {
    process.env.FIRECRAWL_API_KEY = '';
    await expect(alexandria([{ provider: 'cloro', capability: 'search/google' }])).rejects.toThrow(/FIRECRAWL_API_KEY/);
  });
});

describe('add-on prices', () => {
  it('bills SERP depth by the page and Adyntel ad text as an add-on', () => {
    expect(creditsFor({ provider: 'dataforseo', capability: 'serp/google-organic', options: { depth: 20 } })).toBe(2);
    expect(creditsFor({ provider: 'adyntel', capability: 'google/ads', options: { extract_text: true } })).toBe(10);
  });
});
