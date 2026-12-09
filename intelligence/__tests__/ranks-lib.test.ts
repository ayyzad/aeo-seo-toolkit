import { describe, it, expect } from 'vitest';
import { rankDelta, rowFromSerp, type RankSeed } from '../ranks-lib.js';
import type { OrganicSerpItem } from '../../shared/lib/dataforseo.js';

const seed: RankSeed = { keyword: 'espresso machines', clusterId: 'c', source: 'cluster' };

describe('rowFromSerp', () => {
  it('finds our rank and the top organic domain', () => {
    const items: OrganicSerpItem[] = [
      { type: 'organic', rankGroup: 1, rankAbsolute: 1, domain: 'steamwell.example', url: 'https://steamwell.example/a', title: 'Steamwell' },
      { type: 'organic', rankGroup: 4, rankAbsolute: 4, domain: 'www.brewline.example', url: 'https://brewline.example/blog/x', title: 'Brewline' },
    ];
    const row = rowFromSerp(seed, items, 'brewline.example', 10, 0.001);
    expect(row.ourRank).toBe(4);
    expect(row.ourUrl).toContain('/blog/x');
    expect(row.topDomain).toBe('steamwell.example');
  });

  it('is null when we are not on the SERP', () => {
    const items: OrganicSerpItem[] = [
      { type: 'organic', rankGroup: 1, rankAbsolute: 1, domain: 'steamwell.example', url: 'https://steamwell.example/a', title: 'Steamwell' },
    ];
    expect(rowFromSerp(seed, items, 'brewline.example', 10, 0).ourRank).toBeNull();
  });
});

describe('rankDelta', () => {
  it('positive means we moved toward position 1', () => {
    const cur = rowFromSerp(seed, [], 'x.com', 10, 0);
    expect(rankDelta({ ...cur, ourRank: 4 }, { ...cur, ourRank: 8 }).delta).toBe(4);
    expect(rankDelta({ ...cur, ourRank: 10 }, { ...cur, ourRank: 4 }).delta).toBe(-6);
  });
});
