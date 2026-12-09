import { describe, it, expect } from 'vitest';
import { aggregatePageRows, type GscRow } from '../gsc.js';
import { canonicalPagePath, pageMatchRegex } from '../../seo/ids.js';

const row = (url: string, impressions: number, clicks = 0, position = 0): GscRow => ({
  keys: [url],
  impressions,
  clicks,
  ctr: impressions ? clicks / impressions : 0,
  position,
});

describe('canonicalPagePath', () => {
  it('strips host, www, query, fragment, trailing slash and case', () => {
    expect(canonicalPagePath('https://www.brewline.example/blog/Post-A/?srsltid=x#frag')).toBe('/blog/post-a');
    expect(canonicalPagePath('https://brewline.example/')).toBe('/');
    expect(canonicalPagePath('/pricing')).toBe('/pricing');
    expect(canonicalPagePath('blog/series/x')).toBe('/blog/series/x');
  });
});

describe('aggregatePageRows', () => {
  it('merges www/apex/fragment/query variants into one page with weighted position', () => {
    const rows = [
      row('https://brewline.example/blog/post-a', 72, 2, 10),
      row('https://www.brewline.example/blog/post-a', 53, 1, 20),
      row('https://brewline.example/blog/post-a#section', 25, 0, 8),
      row('https://brewline.example/blog/post-a?srsltid=abc', 0, 0, 0),
    ];
    const out = aggregatePageRows(rows);
    expect(out).toHaveLength(1);
    const p = out[0];
    expect(p.path).toBe('/blog/post-a');
    expect(p.slug).toBe('post-a');
    expect(p.page).toBe('https://brewline.example/blog/post-a');
    expect(p.impressions).toBe(150);
    expect(p.clicks).toBe(3);
    expect(p.variants).toBe(4);
    // (72*10 + 53*20 + 25*8) / 150
    expect(p.position).toBeCloseTo((720 + 1060 + 200) / 150, 5);
    expect(p.ctr).toBeCloseTo(3 / 150, 6);
  });

  it('keeps non-blog pages only when blogOnly is false', () => {
    const rows = [row('https://brewline.example/pricing', 600, 4, 8), row('https://brewline.example/blog/x', 10)];
    expect(aggregatePageRows(rows).map((p) => p.path)).toEqual(['/blog/x']);
    const all = aggregatePageRows(rows, { blogOnly: false }).map((p) => p.path);
    expect(all).toEqual(['/pricing', '/blog/x']);
    expect(aggregatePageRows(rows, { blogOnly: false })[0].slug).toBe('');
  });

  it('sorts by impressions descending', () => {
    const out = aggregatePageRows([row('https://h/blog/a', 5), row('https://h/blog/b', 50)]);
    expect(out.map((p) => p.slug)).toEqual(['b', 'a']);
  });
});

describe('pageMatchRegex', () => {
  it('matches every variant of one page and not a longer slug', () => {
    const re = new RegExp(pageMatchRegex('https://brewline.example/blog/post-a').replace(/^\(\?i\)/, ''), 'i');
    for (const u of [
      'https://brewline.example/blog/post-a',
      'https://www.brewline.example/blog/post-a/',
      'http://brewline.example/blog/Post-A#x',
      'https://brewline.example/blog/post-a?srsltid=1',
    ]) expect(u).toMatch(re);
    expect('https://brewline.example/blog/post-a-2').not.toMatch(re);
    expect('https://other.app/blog/post-a').not.toMatch(re);
  });

  it('handles the homepage and path-only input with a domain', () => {
    const home = new RegExp(pageMatchRegex('https://brewline.example/').replace(/^\(\?i\)/, ''), 'i');
    expect('https://brewline.example/').toMatch(home);
    expect('https://brewline.example/pricing').not.toMatch(home);
    const pricing = new RegExp(pageMatchRegex('/pricing', 'brewline.example').replace(/^\(\?i\)/, ''), 'i');
    expect('https://www.brewline.example/pricing').toMatch(pricing);
    expect('https://brewline.example/pricing-guide').not.toMatch(pricing);
  });
});
