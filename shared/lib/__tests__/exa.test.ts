import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { alexandriaSpend } from '../alexandria.js';
import { clearIntelCache } from '../intel-cache.js';
import { exaSearch, exaSearchFacts, exaVerifyClaim, isExaConfigured } from '../exa.js';
import { firecrawlSearchCredits, useFirecrawlSearchFetch } from '../firecrawl-search.js';

// Never touch the real store of paid responses.
const TMP = mkdtempSync(join(tmpdir(), 'exa-test-'));
process.env.INTEL_CACHE_DIR = TMP;

const WEB = [
  { url: 'https://www.reddit.com/r/espresso/comments/x', title: 'Thread', description: 'chat', markdown: '# Thread' },
  { url: 'https://steamwell.example/report', title: 'Steamwell 2026 report', description: 'data', markdown: 'A'.repeat(6000) },
  { url: 'https://grindhouse.example/blog', title: '', description: 'snippet only' },
];

const sent: any[] = [];
const saved = process.env.FIRECRAWL_API_KEY;
beforeEach(() => {
  process.env.FIRECRAWL_API_KEY = 'test-key';
  clearIntelCache({ all: true });
  sent.length = 0;
  alexandriaSpend.credits = 0;
  alexandriaSpend.calls = 0;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  useFirecrawlSearchFetch(async (body) => {
    sent.push(body);
    return { status: 200, json: { success: true, data: { web: WEB }, creditsUsed: 5 } };
  });
});
afterEach(() => {
  useFirecrawlSearchFetch();
  vi.restoreAllMocks();
  if (saved === undefined) delete process.env.FIRECRAWL_API_KEY;
  else process.env.FIRECRAWL_API_KEY = saved;
});
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe('exaSearch on Firecrawl search', () => {
  it('is configured by the Firecrawl key', () => {
    expect(isExaConfigured()).toBe(true);
    process.env.FIRECRAWL_API_KEY = '';
    expect(isExaConfigured()).toBe(false);
  });

  it('maps options to the search request and results to hits, and caches', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-20T12:00:00Z'), toFake: ['Date'] });
    const opts = {
      numResults: 5,
      includeDomains: ['https://steamwell.example/', 'grindhouse.example'],
      excludeDomains: ['reddit.com', 'grindhouse.example'],
      recentDays: 30,
      maxCharacters: 100,
      type: 'neural' as const,
    };
    const hits = await exaSearch('espresso grinder market', opts);
    vi.useRealTimers();
    expect(sent[0]).toEqual({
      query: 'espresso grinder market',
      limit: 5,
      includeDomains: ['steamwell.example', 'grindhouse.example'],
      excludeDomains: ['reddit.com'],
      date: { from: '2026-11-20' },
      scrapeOptions: { formats: ['markdown'], onlyMainContent: true },
    });
    expect(hits[1]).toEqual({ url: 'https://steamwell.example/report', title: 'Steamwell 2026 report', text: 'A'.repeat(100), publishedDate: undefined });
    expect(hits[2]).toMatchObject({ title: 'https://grindhouse.example/blog', text: undefined });
    expect(alexandriaSpend.credits).toBe(5);
  });

  it('caches by request', async () => {
    await exaSearch('q');
    await exaSearch('q');
    expect(sent).toHaveLength(1);
    expect(sent[0].excludeDomains).toContain('reddit.com');
  });

  it('returns [] on failure and never caches the error', async () => {
    useFirecrawlSearchFetch(async () => ({ status: 400, json: { success: false, error: 'bad request' } }));
    expect(await exaSearch('q')).toEqual([]);
    useFirecrawlSearchFetch(async () => ({ status: 200, json: { success: true, data: { web: WEB } } }));
    expect(await exaSearch('q')).toHaveLength(3);
  });

  it('estimates 2 credits per 10 results plus a scrape each', () => {
    expect(firecrawlSearchCredits(8)).toBe(10);
    expect(firecrawlSearchCredits(20, false)).toBe(4);
  });
});

describe('exaSearchFacts / exaVerifyClaim', () => {
  it('keep only hits with page text', async () => {
    const pages = await exaSearchFacts('grinder statistics', 3);
    expect(pages.map((p) => p.url)).toEqual(['https://www.reddit.com/r/espresso/comments/x', 'https://steamwell.example/report']);
    expect(sent[0].limit).toBe(3);
  });

  it('verify skips social hosts', async () => {
    const page = await exaVerifyClaim('Steamwell sold 1 million grinders in 2026');
    expect(page?.url).toBe('https://steamwell.example/report');
    expect(page?.markdown).toHaveLength(2000);
  });
});
