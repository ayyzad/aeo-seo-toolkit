import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useAlexandriaFetch, type AlexandriaCall } from '../../lib/alexandria.js';
import { clearIntelCache } from '../../lib/intel-cache.js';
import { maxPagesFor, readSocialPage, scrapeSocialAccounts } from '../scrape.js';

// Recorded shapes, built from the ScrapeCreators contracts' field lists.
const igPage = (n: number, next?: string) => ({
  success: true,
  num_results: n,
  more_available: !!next,
  next_max_id: next,
  items: Array.from({ length: n }, (_, i) => ({
    id: `ig${next ?? 'last'}${i}`, code: `C${i}${next ?? 'z'}`, media_type: 1, taken_at: 1765000000 + i,
    caption: { text: `Dial in your grind https://brewline.example/blog/espresso-grind-size-guide #${i}` },
    play_count: 0, comment_count: 2, like_count: 10 + i, url: undefined,
  })),
});
const ttPage = {
  success: true,
  max_cursor: 1765000000000,
  aweme_list: [
    {
      aweme_id: '7400000000000000001', desc: 'Grindhouse morning routine',
      create_time: 1765000000, share_url: 'https://www.tiktok.com/@grindhouse_coffee/video/7400000000000000001?lang=en',
      statistics: { digg_count: 500, comment_count: 20, share_count: 5, play_count: 50000 },
    },
  ],
};
const fbPage = {
  success: true,
  posts: [
    { id: 'fb1', text: 'New Steamwell grinder is here', url: 'https://www.facebook.com/steamwell/posts/fb1', reactionCount: 40, commentCount: 3, publishTime: 1765000000 },
  ],
};

const DIR = mkdtempSync(join(tmpdir(), 'social-scrape-test-'));
process.env.INTEL_CACHE_DIR = join(DIR, 'cache');
const sent: AlexandriaCall[] = [];

beforeAll(() => {
  mkdirSync(join(DIR, 'sites', 'brewline'), { recursive: true });
  writeFileSync(
    join(DIR, 'sites', 'brewline', 'social-accounts.json'),
    JSON.stringify({
      resultsLimit: 20,
      accounts: [
        { id: 'brewline-instagram', role: 'own', platform: 'instagram', username: '@brewline' },
        { id: 'grindhouse-tiktok', role: 'competitor', platform: 'tiktok', username: 'grindhouse_coffee', brand: 'Grindhouse' },
        { id: 'steamwell-facebook', role: 'competitor', platform: 'facebook', username: 'steamwell', brand: 'Steamwell' },
      ],
    }),
  );
  vi.spyOn(process, 'cwd').mockReturnValue(DIR);
  vi.stubEnv('FIRECRAWL_API_KEY', 'test');
  useAlexandriaFetch(async (body: any) => {
    sent.push(...body.alexandria);
    const data = (c: AlexandriaCall) =>
      c.capability === 'instagram/user-posts'
        ? c.options?.next_max_id ? igPage(12) : igPage(12, 'page2')
        : c.capability === 'tiktok/user-videos' ? ttPage : fbPage;
    return { status: 200, json: { data: { alexandria: body.alexandria.map((c: AlexandriaCall) => ({ data: data(c) })) } } };
  });
});

afterEach(() => clearIntelCache({ all: true }));
afterAll(() => {
  useAlexandriaFetch();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(DIR, { recursive: true, force: true });
});

describe('readSocialPage', () => {
  it('maps a missing or empty response to no rows', () => {
    expect(readSocialPage('instagram', null)).toEqual({ rows: [], next: undefined });
    expect(readSocialPage('tiktok', {}).rows).toEqual([]);
  });
});

describe('scrapeSocialAccounts via Firecrawl', () => {
  it('pages instagram up to the posts limit and maps every platform', async () => {
    expect(maxPagesFor(20)).toBe(2);
    sent.length = 0;
    const r = await scrapeSocialAccounts({ siteId: 'brewline', platform: 'instagram' });
    expect(r.failed).toEqual([]);
    expect(sent.map((c) => c.capability)).toEqual(['instagram/user-posts', 'instagram/user-posts']);
    expect(sent[1]!.options).toMatchObject({ handle: 'brewline', next_max_id: 'page2' });

    const ig = r.posts.filter((p) => p.platform === 'instagram');
    expect(ig.length).toBe(20);
    expect(ig[0]!.url).toMatch(/^https:\/\/www\.instagram\.com\/p\//);
    expect(ig[0]!.linkedPageIds).toEqual(['espresso-grind-size-guide']);

    // One post each is one page each.
    sent.length = 0;
    const r2 = await scrapeSocialAccounts({ siteId: 'brewline', role: 'competitor', resultsLimit: 1 });
    expect(sent.map((c) => c.capability)).toEqual(['tiktok/user-videos', 'facebook/profile-posts']);
    const tt = r2.posts.find((p) => p.platform === 'tiktok')!;
    expect(tt).toMatchObject({ caption: 'Grindhouse morning routine', url: 'https://www.tiktok.com/@grindhouse_coffee/video/7400000000000000001' });
    expect(tt.metrics).toEqual({ likes: 500, comments: 20, shares: 5, views: 50000, engagement: 525 });
    expect(tt.publishedAt).toBe(new Date(1765000000 * 1000).toISOString());

    const fb = r2.posts.find((p) => p.platform === 'facebook')!;
    expect(fb.metrics).toMatchObject({ likes: 40, comments: 3, shares: 0 });
  });

  it('serves a rerun from the cache; --force re-spends', async () => {
    const opts = { siteId: 'brewline', platform: 'tiktok' as const, resultsLimit: 5 };
    await scrapeSocialAccounts(opts);
    sent.length = 0;
    await scrapeSocialAccounts(opts);
    expect(sent.length).toBe(0);
    await scrapeSocialAccounts({ ...opts, force: true });
    expect(sent.length).toBe(1);
  });
});
