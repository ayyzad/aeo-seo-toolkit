import { describe, it, expect } from 'vitest';
import {
  normalizeRedditItem,
  buildRedditSignals,
  buildRedditRollup,
  isRelevantRedditItem,
} from '../normalize.js';
import { buildRedditActorInput } from '../scrape.js';
import type { RedditIntelConfig } from '../types.js';

const config: RedditIntelConfig = {
  actor: 'trudax/reddit-scraper-lite',
  maxItemsPerSearch: 10,
  brandTerms: ['brewline'],
  competitorTerms: ['steamwell', 'grindhouse'],
  painPointQueries: ['machine broke after'],
  subreddits: ['espresso'],
  categoryMarkers: ['espresso machine', 'portafilter', 'grinder'],
};

describe('normalizeRedditItem', () => {
  it('detects brand and competitor hits', () => {
    const item = normalizeRedditItem(
      {
        id: 't3_abc',
        title: 'Steamwell alternative?',
        body: 'Mine broke after a year. Wish Brewline sold near my city.',
        url: 'https://reddit.com/r/espresso/comments/abc',
        parsedCommunityName: 'espresso',
        upVotes: 42,
        numberOfComments: 10,
      },
      'search:test',
      config,
    );
    expect(item).toBeTruthy();
    expect(item!.brandHits).toContain('brewline');
    expect(item!.competitorHits).toContain('steamwell');
    expect(item!.score).toBe(42);
  });
});

describe('isRelevantRedditItem', () => {
  it('keeps brand/competitor hits', () => {
    const item = normalizeRedditItem(
      {
        id: '1',
        title: 'Steamwell sucks',
        body: 'Grindhouse is better',
        upVotes: 1,
      },
      'search:test',
      config,
    )!;
    expect(isRelevantRedditItem(item)).toBe(true);
  });

  it('drops off-topic noise when category markers are configured', () => {
    const item = normalizeRedditItem(
      {
        id: '2',
        title: undefined,
        body: 'steaming vegetables in the yard helps wear the dog out',
        upVotes: 0,
      },
      'search:"steamwell"',
      config,
    )!;
    expect(item.brandHits).toEqual([]);
    expect(item.competitorHits).toEqual([]);
    expect(isRelevantRedditItem(item, config.categoryMarkers)).toBe(false);
    expect(isRelevantRedditItem(item)).toBe(true); // no markers configured: nothing is dropped
  });

  it('keeps category language without exact competitor string', () => {
    const item = normalizeRedditItem(
      {
        id: '3',
        title: 'Best espresso machine right now?',
        body: 'Looking for a grinder and a portafilter that last',
        upVotes: 10,
      },
      'search:pain',
      config,
    )!;
    expect(isRelevantRedditItem(item, config.categoryMarkers)).toBe(true);
  });
});

describe('buildRedditActorInput searchMode', () => {
  it('restricts keyword search to curated subreddits', () => {
    const calls = buildRedditActorInput(
      {
        ...config,
        searchMode: 'subreddit-restricted',
        subreddits: ['espresso', 'frugal'],
        maxSearchSubs: 8,
      },
      'searches',
      ['steamwell'],
    );
    expect(calls.length).toBe(2);
    expect(calls[0]).toEqual({
      provider: 'scrapecreators',
      capability: 'reddit/search-posts',
      options: { query: 'subreddit:espresso steamwell', sort: 'relevance', timeframe: 'year' },
    });
  });

  it('global mode searches posts and comments once per query', () => {
    const calls = buildRedditActorInput(
      { ...config, searchMode: 'global' },
      'searches',
      ['grindhouse'],
    );
    expect(calls.map((c) => c.options)).toEqual([
      { query: 'grindhouse', sort: 'relevance' },
      { query: 'grindhouse', filter: 'comments', sort: 'relevance' },
    ]);
  });

  it('reads one subreddit feed per curated sub', () => {
    const calls = buildRedditActorInput(config, 'subreddits', ['r/espresso']);
    expect(calls).toEqual([
      { provider: 'scrapecreators', capability: 'reddit/subreddit-posts', options: { subreddit: 'espresso', sort: 'hot', trim: true } },
    ]);
  });
});

describe('signals', () => {
  it('emits brand, competitor, and pain signals', () => {
    const item = normalizeRedditItem(
      {
        id: '1',
        title: 'Grindhouse not worth it',
        body: 'Broke again. Looking for an alternative to Steamwell.',
        upVotes: 5,
      },
      'pain:test',
      config,
    )!;
    const signals = buildRedditSignals([item]);
    const kinds = new Set(signals.map((s) => s.kind));
    expect(kinds.has('competitor-mention')).toBe(true);
    expect(kinds.has('pain-point') || kinds.has('opportunity-angle')).toBe(true);
    const rollup = buildRedditRollup([item], signals);
    expect(rollup.competitorMentions).toBeGreaterThan(0);
  });

  it('does not emit opportunity from bare "recommend" without brand context', () => {
    const item = normalizeRedditItem(
      {
        id: 'noise',
        title: 'Dog training tips',
        body: 'I recommend treats when they walk next to you',
        upVotes: 2,
      },
      'search:steam',
      config,
    )!;
    const signals = buildRedditSignals([item]);
    expect(signals.some((s) => s.kind === 'opportunity-angle')).toBe(false);
  });
});
