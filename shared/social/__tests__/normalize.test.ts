import { describe, it, expect } from 'vitest';
import {
  normalizeApifyItem,
  linkedPageIdsFromCaption,
  buildCompetitiveRollup,
  buildAccountSummaries,
  extractTranscript,
  analysisText,
} from '../normalize.js';
import type { SocialAccountConfig } from '../types.js';
import { buildActorInput } from '../scrape.js';

const brewlineIg: SocialAccountConfig = {
  id: 'brewline-instagram',
  role: 'own',
  platform: 'instagram',
  username: 'brewline',
  brand: 'Brewline',
};

const grindhouseTt: SocialAccountConfig = {
  id: 'grindhouse-tiktok',
  role: 'competitor',
  platform: 'tiktok',
  username: 'grindhouse_coffee',
  brand: 'Grindhouse',
};

describe('linkedPageIdsFromCaption', () => {
  it('extracts blog slugs from urls', () => {
    const ids = linkedPageIdsFromCaption(
      'Read more https://brewline.example/blog/best-home-espresso-machines-under-500 cool',
    );
    expect(ids).toContain('best-home-espresso-machines-under-500');
  });
});

describe('extractTranscript', () => {
  it('reads videoMeta and segment arrays', () => {
    expect(
      extractTranscript({
        videoMeta: { subtitleText: 'Tamp level and your shot will not taste sour' },
      }),
    ).toMatch(/not taste sour/);
    expect(extractTranscript({ subtitles: [{ text: 'Hello' }, { text: 'world' }] })).toBe('Hello world');
  });
  it('is undefined when the actor returned no spoken text', () => {
    expect(extractTranscript({ text: 'caption only' })).toBeUndefined();
  });
});

describe('normalizeApifyItem tiktok transcript', () => {
  it('stores the transcript and uses it for page link extraction and theme text', () => {
    const post = normalizeApifyItem(
      {
        id: 'tt1',
        diggCount: 10,
        commentCount: 1,
        shareCount: 0,
        playCount: 100,
        text: 'Caption only',
        videoMeta: {
          subtitleText: 'See https://brewline.example/blog/why-your-espresso-tastes-sour',
        },
      },
      grindhouseTt,
    );
    expect(post?.transcript).toMatch(/why-your-espresso/);
    expect(post?.linkedPageIds).toContain('why-your-espresso-tastes-sour');
    expect(analysisText(post!)).toMatch(/Caption only/);
    expect(analysisText(post!)).toMatch(/espresso/);
  });
});

describe('normalizeApifyItem instagram', () => {
  it('maps common instagram-scraper fields', () => {
    const post = normalizeApifyItem(
      {
        id: '123',
        shortCode: 'AbC123',
        url: 'https://www.instagram.com/p/AbC123/',
        likesCount: 50,
        commentsCount: 4,
        caption: 'Hello https://brewline.example/blog/why-your-espresso-tastes-sour',
        timestamp: '2026-07-01T00:00:00.000Z',
      },
      brewlineIg,
    );
    expect(post).toBeTruthy();
    expect(post!.metrics.likes).toBe(50);
    expect(post!.metrics.engagement).toBe(54);
    expect(post!.linkedPageIds).toContain('why-your-espresso-tastes-sour');
    expect(post!.role).toBe('own');
  });
});

describe('normalizeApifyItem tiktok', () => {
  it('maps clockworks-style fields', () => {
    const post = normalizeApifyItem(
      {
        id: '712345',
        diggCount: 1000,
        commentCount: 20,
        shareCount: 5,
        playCount: 50000,
        text: 'Is a grinder worth more than the machine?',
        createTime: 1720000000,
      },
      grindhouseTt,
    );
    expect(post).toBeTruthy();
    expect(post!.metrics.views).toBe(50000);
    expect(post!.metrics.engagement).toBe(1025);
    expect(post!.role).toBe('competitor');
    expect(post!.platform).toBe('tiktok');
  });
});

describe('buildActorInput', () => {
  it('reads instagram posts by handle', () => {
    expect(buildActorInput(brewlineIg, 15)).toEqual({
      provider: 'scrapecreators',
      capability: 'instagram/user-posts',
      options: { handle: 'brewline', trim: true },
    });
  });

  it('reads tiktok videos by handle, and a later page by cursor', () => {
    const call = buildActorInput(grindhouseTt, 10, '1700000000000');
    expect(call.capability).toBe('tiktok/user-videos');
    expect(call.options).toMatchObject({ handle: 'grindhouse_coffee', max_cursor: '1700000000000' });
  });
});

describe('rollups', () => {
  it('summarizes competitive engagement', () => {
    const posts = [
      normalizeApifyItem({ id: '1', likesCount: 10, commentsCount: 0, caption: 'a' }, brewlineIg)!,
      normalizeApifyItem({ id: '2', diggCount: 100, commentCount: 0, shareCount: 0, text: 'b' }, grindhouseTt)!,
    ];
    const competitive = buildCompetitiveRollup(posts);
    expect(competitive.some((c) => c.platform === 'instagram' && c.ownEngagement === 10)).toBe(true);
    expect(competitive.some((c) => c.platform === 'tiktok' && c.competitorEngagement === 100)).toBe(true);

    const summaries = buildAccountSummaries(posts, [brewlineIg, grindhouseTt]);
    expect(summaries.find((s) => s.accountId === 'brewline-instagram')?.posts).toBe(1);
  });
});
