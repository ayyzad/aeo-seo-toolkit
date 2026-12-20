import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useAlexandriaFetch, type AlexandriaCall } from '../../lib/alexandria.js';
import { clearIntelCache } from '../../lib/intel-cache.js';
import { fromScrapeCreatorsPost, loadRedditConfig, planRedditCalls, scrapeRedditIntel } from '../scrape.js';

// Recorded shapes, built from the ScrapeCreators contracts' field lists (search-posts / subreddit-posts:
// posts[]; post-comments: post + comments[] with replies.items).
const searchPage = {
  success: true,
  after: 't3_next',
  posts: [
    {
      id: 'abc1', name: 't3_abc1', author: 'tamper', author_fullname: 't2_x', subreddit: 'espresso',
      title: 'Steamwell vs Brewline for a first machine?', selftext: 'Looking for a reliable espresso machine under $500.',
      downs: 0, upvote_ratio: 0.97, ups: 41, total_awards_received: 0, score: 41, created: 1765000000,
      num_comments: 12, url: 'https://www.reddit.com/r/espresso/comments/abc1/steamwell_vs_brewline/', is_video: false,
      created_utc: 1765000000,
    },
    {
      id: 'zzz9', name: 't3_zzz9', author: 'x', subreddit: 'espresso', title: 'Weekly photo thread',
      selftext: 'Show us your setup', score: 3, num_comments: 0, url: 'https://example.org/img.jpg', created_utc: 1765000100,
    },
  ],
};
const commentsPage = {
  success: true,
  post: { id: 'abc1', title: 'Steamwell vs Brewline for a first machine?', num_comments: 12 },
  comments: [
    {
      id: 'c1', author: 'puck', author_fullname: 't2_y', body: 'Steamwell broke after a year, too expensive to fix.',
      name: 't1_c1', created_utc: 1765000500, created_at_iso: '2025-12-06T05:41:40.000Z', parent_id: 't3_abc1',
      url: 'https://www.reddit.com/r/espresso/comments/abc1/_/c1/', ups: 9, downs: 0, score: 9,
      replies: { items: [{ id: 'c2', body: 'Grindhouse support was better for me.', score: 2, created_utc: 1765000600 }] },
    },
  ],
};

const DIR = mkdtempSync(join(tmpdir(), 'reddit-scrape-test-'));
process.env.INTEL_CACHE_DIR = join(DIR, 'cache');
const sent: AlexandriaCall[] = [];

beforeAll(() => {
  mkdirSync(join(DIR, 'sites', 'brewline'), { recursive: true });
  writeFileSync(
    join(DIR, 'sites', 'brewline', 'reddit-intel.json'),
    JSON.stringify({
      maxItemsPerSearch: 10,
      brandTerms: ['brewline'],
      competitorTerms: ['steamwell'],
      painPointQueries: [],
      subreddits: ['espresso'],
      categoryMarkers: ['espresso machine'],
      maxCommentThreads: 1,
    }),
  );
  vi.spyOn(process, 'cwd').mockReturnValue(DIR);
  vi.stubEnv('FIRECRAWL_API_KEY', 'test');
  useAlexandriaFetch(async (body: any) => {
    sent.push(...body.alexandria);
    return {
      status: 200,
      json: {
        data: {
          alexandria: body.alexandria.map((c: AlexandriaCall) => ({
            data: c.capability === 'reddit/post-comments' ? commentsPage : searchPage,
          })),
        },
      },
    };
  });
});

afterEach(() => clearIntelCache({ all: true }));
afterAll(() => {
  useAlexandriaFetch();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(DIR, { recursive: true, force: true });
});

describe('fromScrapeCreatorsPost', () => {
  it('links the thread, not a link post target, and maps counts', () => {
    const row = fromScrapeCreatorsPost(searchPage.posts[1]);
    expect(row.url).toBe('https://www.reddit.com/r/espresso/comments/zzz9/');
    expect(row.numComments).toBe(0);
    expect(fromScrapeCreatorsPost({}).id).toBeUndefined();
  });
});

describe('scrapeRedditIntel via Firecrawl', () => {
  it('plans 1-credit calls and collects posts plus the busiest thread comments', async () => {
    const plan = planRedditCalls(loadRedditConfig('brewline'));
    // 2 queries × 1 sub + 1 subreddit feed
    expect(plan.calls.length).toBe(3);
    expect(plan.maxCommentThreads).toBe(1);

    sent.length = 0;
    const snap = await scrapeRedditIntel({ siteId: 'brewline' });
    expect(sent.map((c) => c.capability)).toEqual([
      'reddit/search-posts',
      'reddit/search-posts',
      'reddit/subreddit-posts',
      'reddit/post-comments',
    ]);
    expect(snap.meta.source).toBe('firecrawl');
    expect(snap.meta.searchesRun).toBe(4);
    const post = snap.items.find((i) => i.id === 'reddit:abc1')!;
    expect(post).toMatchObject({ type: 'post', subreddit: 'espresso', score: 41, numComments: 12 });
    expect(post.brandHits).toEqual(['brewline']);
    const comment = snap.items.find((i) => i.id === 'reddit:c1')!;
    expect(comment).toMatchObject({ type: 'comment', subreddit: 'espresso', source: 'comments:reddit:abc1' });
    // The off-topic photo thread is dropped as noise; the reply names no brand or category either.
    expect(snap.items.some((i) => i.id === 'reddit:zzz9')).toBe(false);
  });

  it('serves a rerun from the 7-day cache, and --force re-spends', async () => {
    await scrapeRedditIntel({ siteId: 'brewline' });
    sent.length = 0;
    await scrapeRedditIntel({ siteId: 'brewline' });
    expect(sent.length).toBe(0);
    await scrapeRedditIntel({ siteId: 'brewline', force: true });
    expect(sent.length).toBe(4);
  });
});
