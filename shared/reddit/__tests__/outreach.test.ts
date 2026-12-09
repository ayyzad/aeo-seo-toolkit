import { describe, expect, it } from 'vitest';
import { buildRedditOutreachList, threadUrl } from '../outreach.js';
import type { RedditSnapshot } from '../types.js';

describe('threadUrl', () => {
  it('collapses comment permalink to parent post', () => {
    const u =
      'https://www.reddit.com/r/espresso/comments/abc123/my_slug/commentid/';
    expect(threadUrl(u)).toBe(
      'https://www.reddit.com/r/espresso/comments/abc123/my_slug/',
    );
  });
});

describe('buildRedditOutreachList', () => {
  const snapshot: RedditSnapshot = {
    meta: {
      siteId: 'example-site',
      generatedAt: '2026-08-03T12:00:00.000Z',
      source: 'apify',
      schemaVersion: 1,
      searchesRun: 1,
      itemsCollected: 3,
    },
    items: [
      {
        id: 'p1',
        type: 'post',
        title: 'Best machines list',
        body: 'I use Steamwell and Grindhouse',
        url: 'https://www.reddit.com/r/espresso/comments/rm1/best_machines_list/',
        subreddit: 'espresso',
        author: 'human',
        score: 10,
        numComments: 20,
        brandHits: [],
        competitorHits: ['steamwell', 'grindhouse'],
        source: 'test',
      },
      {
        id: 'c1',
        type: 'comment',
        body: 'Steamwell is better',
        url: 'https://www.reddit.com/r/espresso/comments/rm1/best_machines_list/xyz/',
        subreddit: 'espresso',
        author: 'AutoModerator',
        score: 1,
        numComments: 0,
        brandHits: [],
        competitorHits: ['steamwell'],
        source: 'test',
      },
      {
        id: 'p2',
        type: 'post',
        title: 'Unrelated',
        body: 'hello',
        url: 'https://www.reddit.com/r/pics/comments/x/unrelated/',
        subreddit: 'pics',
        author: 'someone',
        score: 100,
        numComments: 5,
        brandHits: [],
        competitorHits: [],
        source: 'test',
      },
    ],
    signals: [
      {
        kind: 'competitor-mention',
        summary: 'Best machines list',
        itemId: 'p1',
        url: 'https://www.reddit.com/r/espresso/comments/rm1/best_machines_list/',
        subreddit: 'espresso',
        score: 15,
        terms: ['steamwell', 'grindhouse'],
      },
    ],
    rollup: {
      brandMentions: 0,
      competitorMentions: 2,
      byCompetitor: { steamwell: 2, grindhouse: 1 },
      bySubreddit: { espresso: 2 },
      topPainPhrases: [],
    },
  };

  it('ranks competitor threads and skips bots / irrelevant', () => {
    const list = buildRedditOutreachList(snapshot, { limit: 10 });
    expect(list.length).toBe(1);
    expect(list[0].url).toContain('best_machines_list');
    expect(list[0].competitorHits).toContain('steamwell');
  });
});
