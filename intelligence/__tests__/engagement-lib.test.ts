import { describe, it, expect } from 'vitest';
import {
  attentionWithoutAction,
  conversionConcentration,
  overperformers,
  siteConversion,
  buildFindings,
  buildRecommendations,
  type PageStat,
  type DeviceStat,
} from '../engagement-lib.js';

const page = (over: Partial<PageStat> & { path: string }): PageStat => ({
  views: 10,
  users: 8,
  secPerView: 10,
  sessions: 10,
  engRate: 0.3,
  bounceRate: 0.7,
  convRate: 0,
  keys: 0,
  isBlog: over.path.startsWith('/blog/'),
  ...over,
});

// Shaped after the real 2026-08 pull: a dominant shallow homepage, an FAQ that
// holds attention and converts nobody, conversions concentrated in two posts.
const pages: PageStat[] = [
  page({ path: '/', views: 4851, users: 3771, secPerView: 6, sessions: 2087, engRate: 0.26, bounceRate: 0.74, convRate: 0.12, keys: 362 }),
  page({ path: '/faq', views: 203, users: 138, secPerView: 50, sessions: 149, engRate: 0.59, bounceRate: 0.41, convRate: 0, keys: 0 }),
  page({ path: '/token', views: 98, users: 81, secPerView: 18, sessions: 54, engRate: 0.24, bounceRate: 0.76, convRate: 0.07, keys: 5 }),
  page({ path: '/espresso-grinders', views: 21, users: 15, secPerView: 41, sessions: 5, engRate: 1, bounceRate: 0, convRate: 0.6, keys: 5 }),
  page({ path: '/blog/dial-in-your-first-espresso-shot', views: 68, users: 39, secPerView: 15, sessions: 46, engRate: 0.72, bounceRate: 0.28, convRate: 0.5, keys: 29 }),
  page({ path: '/blog/how-espresso-pressure-works', views: 93, users: 66, secPerView: 18, sessions: 69, engRate: 0.46, bounceRate: 0.54, convRate: 0.17, keys: 21 }),
  page({ path: '/blog/quiet-one', views: 8, users: 8, secPerView: 5, sessions: 8, engRate: 0.25, bounceRate: 0.75, convRate: 0, keys: 0 }),
  page({ path: '/blog/another-quiet-one', views: 6, users: 6, secPerView: 4, sessions: 6, engRate: 0.2, bounceRate: 0.8, convRate: 0, keys: 0 }),
  page({ path: '/blog/third-quiet-one', views: 5, users: 5, secPerView: 3, sessions: 5, engRate: 0.2, bounceRate: 0.8, convRate: 0, keys: 1 }),
];

const devices: DeviceStat[] = [
  { device: 'mobile', sessions: 3918, engRate: 0.26, convRate: 0.12, avgSessionSec: 61 },
  { device: 'desktop', sessions: 1323, engRate: 0.26, convRate: 0.06, avgSessionSec: 65 },
  { device: 'tablet', sessions: 151, engRate: 0.22, convRate: 0.12, avgSessionSec: 50 },
];

const scrollByPath = new Map([['/', 249], ['/faq', 70]]);

describe('attentionWithoutAction', () => {
  it('finds pages holding attention with no conversion at all', () => {
    const stuck = attentionWithoutAction(pages);
    expect(stuck.map((p) => p.path)).toContain('/faq');
  });

  it('ignores pages that convert, however briefly read', () => {
    const stuck = attentionWithoutAction(pages);
    expect(stuck.map((p) => p.path)).not.toContain('/espresso-grinders');
    expect(stuck.map((p) => p.path)).not.toContain('/');
  });

  it('ignores pages below the session floor', () => {
    const stuck = attentionWithoutAction(pages, { minSessions: 200 });
    expect(stuck).toHaveLength(0);
  });
});

describe('conversionConcentration', () => {
  it('measures how few pages carry the conversions', () => {
    const blog = pages.filter((p) => p.isBlog);
    const { share, top, totalKeys } = conversionConcentration(blog, 2);
    expect(totalKeys).toBe(51);
    expect(top.map((p) => p.path)).toEqual([
      '/blog/dial-in-your-first-espresso-shot',
      '/blog/how-espresso-pressure-works',
    ]);
    expect(share).toBeCloseTo(50 / 51, 2);
  });

  it('handles a set with no conversions at all', () => {
    const { share, totalKeys } = conversionConcentration([page({ path: '/a' })], 2);
    expect(totalKeys).toBe(0);
    expect(share).toBe(0);
  });
});

describe('siteConversion and overperformers', () => {
  it('computes a site rate weighted by sessions', () => {
    const site = siteConversion(pages);
    expect(site.n).toBe(2429);
    expect(site.rate).toBeGreaterThan(0.1);
    expect(site.rate).toBeLessThan(0.2);
  });

  it('flags pages beating twice the site rate', () => {
    const site = siteConversion(pages);
    const over = overperformers(pages, site).map((o) => o.page.path);
    expect(over).toContain('/espresso-grinders');
    expect(over).toContain('/blog/dial-in-your-first-espresso-shot');
    expect(over).not.toContain('/token');
  });
});

describe('buildFindings', () => {
  const findings = buildFindings({ pages, devices, scrollByPath });
  const ids = findings.map((f) => f.id);

  it('detects a dominant page that holds less attention than the rest', () => {
    expect(ids).toContain('dominant-page-shallow');
    const f = findings.find((x) => x.id === 'dominant-page-shallow')!;
    expect(f.headline).toContain('6s');
    expect(f.evidence).toContain('249 deep scrolls');
  });

  it('detects attention without a conversion path', () => {
    expect(ids).toContain('attention-without-action');
  });

  it('detects conversion concentration in the blog', () => {
    expect(ids).toContain('conversion-concentration');
  });

  it('detects a device converting below its engagement, and says whether it is separable', () => {
    const f = findings.find((x) => x.id === 'device-gap');
    expect(f).toBeTruthy();
    expect(f!.headline).toContain('desktop');
    expect(f!.evidence).toContain('do not overlap');
    expect(f!.confidence).toBe('high');
  });

  it('reports nothing when the site is uniform', () => {
    const flat = [page({ path: '/a', views: 100, sessions: 100, convRate: 0.1, keys: 10, secPerView: 20 }), page({ path: '/b', views: 100, sessions: 100, convRate: 0.1, keys: 10, secPerView: 20 })];
    const f = buildFindings({ pages: flat, devices: [devices[0]], scrollByPath: new Map() });
    expect(f).toHaveLength(0);
  });
});

describe('buildRecommendations', () => {
  it('derives an action from each finding and sorts confident ones first', () => {
    const findings = buildFindings({ pages, devices, scrollByPath });
    const recs = buildRecommendations(findings, pages);
    expect(recs.length).toBeGreaterThan(0);
    for (const r of recs) expect(r.from.every((id) => findings.some((f) => f.id === id))).toBe(true);
    const order = { high: 0, medium: 1, low: 2 } as const;
    const seq = recs.map((r) => order[r.confidence]);
    expect([...seq].sort((a, b) => a - b)).toEqual(seq);
  });

  it('names the specific page to fix rather than a category', () => {
    const findings = buildFindings({ pages, devices, scrollByPath });
    const recs = buildRecommendations(findings, pages);
    expect(recs.some((r) => r.action.includes('/faq'))).toBe(true);
  });

  it('returns nothing when there are no findings', () => {
    expect(buildRecommendations([], pages)).toEqual([]);
  });
});
