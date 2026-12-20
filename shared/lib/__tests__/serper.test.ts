import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { alexandriaSpend, useAlexandriaFetch } from '../alexandria.js';
import { clearIntelCache } from '../intel-cache.js';
import { GOOGLE_SEARCH_CREDITS, searchGoogle, searchGoogleNews, searchGoogleRaw } from '../serper.js';

// Never touch the real store of paid responses.
const TMP = mkdtempSync(join(tmpdir(), 'serper-test-'));
process.env.INTEL_CACHE_DIR = TMP;

const GOOGLE = {
  result: {
    organicResults: [
      { title: 'Best espresso grinders', link: 'https://steamwell.example/grinders', snippet: 'Our picks', position: 1 },
      { title: 'Brewline grinder guide', link: 'https://brewline.example/guide', snippet: 'How to choose' },
      { title: 'r/espresso thread', link: 'https://www.reddit.com/r/espresso/comments/abc', snippet: '' },
    ],
    peopleAlsoAsk: [{ question: 'Is a burr grinder worth it?' }, { question: 'How fine for espresso?' }],
    relatedSearches: [{ query: 'grindhouse grinder review' }],
    knowledgeGraph: { title: 'Brewline', type: 'Coffee company' },
    featuredSnippet: { title: 'Grind size', snippet: 'Fine, like table salt.', link: 'https://grindhouse.example/size' },
    shoppingCards: [],
    ads: [{ title: 'Steamwell sale' }],
  },
};

const sent: any[] = [];
const saved = process.env.FIRECRAWL_API_KEY;
beforeEach(() => {
  process.env.FIRECRAWL_API_KEY = 'test-key';
  clearIntelCache({ all: true });
  sent.length = 0;
  alexandriaSpend.credits = 0;
  alexandriaSpend.calls = 0;
  useAlexandriaFetch(async (body: any) => {
    sent.push(...body.alexandria);
    return {
      status: 200,
      json: {
        data: {
          alexandria: body.alexandria.map((c: any) =>
            c.capability === 'search/news'
              ? { data: { result: { newsResults: [{ title: 'Brewline opens a roastery', link: 'https://news.example/brewline', snippet: 'Local news', source: 'News', date: '2026-12-01' }] } } }
              : { data: GOOGLE },
          ),
        },
      },
    };
  });
});
afterEach(() => {
  useAlexandriaFetch();
  if (saved === undefined) delete process.env.FIRECRAWL_API_KEY;
  else process.env.FIRECRAWL_API_KEY = saved;
});
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe('searchGoogle', () => {
  it('maps a Cloro Google page to SerpData, without the paid AI Overview add-on', async () => {
    const serp = await searchGoogle('espresso grinder');
    expect(sent).toEqual([{ provider: 'cloro', capability: 'search/google', options: { query: 'espresso grinder', gl: 'us', hl: 'en' } }]);
    expect(serp.organic).toEqual([
      { title: 'Best espresso grinders', url: 'https://steamwell.example/grinders', snippet: 'Our picks', position: 1 },
      { title: 'Brewline grinder guide', url: 'https://brewline.example/guide', snippet: 'How to choose', position: 2 },
      { title: 'r/espresso thread', url: 'https://www.reddit.com/r/espresso/comments/abc', snippet: '', position: 3 },
    ]);
    expect(serp.peopleAlsoAsk).toEqual(['Is a burr grinder worth it?', 'How fine for espresso?']);
    expect(serp.relatedSearches).toEqual(['grindhouse grinder review']);
    expect(GOOGLE_SEARCH_CREDITS).toBe(5);
    expect(alexandriaSpend.credits).toBe(5);
  });

  it('shares one cached call with searchGoogleRaw', async () => {
    await searchGoogle('espresso grinder');
    await searchGoogleRaw('espresso grinder');
    expect(sent).toHaveLength(1);
  });

  it('throws the provider error (callers fail open)', async () => {
    useAlexandriaFetch(async () => ({ status: 200, json: { data: { alexandria: [{ error: { message: 'upstream_failed', status: 502 } }] } } }));
    await expect(searchGoogle('x')).rejects.toThrow(/upstream_failed/);
  });

  it('needs FIRECRAWL_API_KEY', async () => {
    process.env.FIRECRAWL_API_KEY = '';
    await expect(searchGoogle('x')).rejects.toThrow(/FIRECRAWL_API_KEY/);
  });
});

describe('searchGoogleNews', () => {
  it('maps news results to organic rows', async () => {
    const serp = await searchGoogleNews('brewline');
    expect(sent[0]).toMatchObject({ provider: 'cloro', capability: 'search/news', options: { query: 'brewline', gl: 'us' } });
    expect(serp).toEqual({
      organic: [{ title: 'Brewline opens a roastery', url: 'https://news.example/brewline', snippet: 'Local news', position: 1 }],
      peopleAlsoAsk: [],
      relatedSearches: [],
    });
  });
});

describe('searchGoogleRaw', () => {
  it('maps the feature blocks; the AI Overview is null because it is not requested', async () => {
    const raw = await searchGoogleRaw('espresso grinder');
    expect(raw.organic).toHaveLength(3);
    expect(raw.answerBox).toEqual({ title: 'Grind size', snippet: 'Fine, like table salt.', link: 'https://grindhouse.example/size' });
    expect(raw.knowledgeGraph).toEqual({ title: 'Brewline', type: 'Coffee company' });
    expect(raw.aiOverview).toBeNull();
    expect(raw.peopleAlsoAsk).toHaveLength(2);
    expect(raw.featureKeys.sort()).toEqual(['ads', 'featuredSnippet', 'knowledgeGraph', 'peopleAlsoAsk', 'relatedSearches']);
  });
});
