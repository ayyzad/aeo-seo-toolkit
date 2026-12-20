/**
 * AI-answer work ranks by what its page is worth: a page that converts above the site gets the
 * SEO rules' +0.1, busier pages a small tie-break, and a site without GA4 ranks as before.
 */
import { describe, expect, it } from 'vitest';
import { GraphBuilder } from '../../ontology/graph.js';
import { boostByPageValue } from '../rules/seo.js';
import { driverOf, type Decision } from '../../ontology/types.js';
import { mergeSameWork } from '../rules/aeo.js';

const SITE = 'example-site';
const DOMAIN = 'brewline.example';

function page(g: GraphBuilder, slug: string, sessions: number, keyEvents: number, path?: string) {
  const pid = `page:${SITE}:${slug}`;
  g.ensure(pid, 'Page', slug, { pageId: slug, ...(path ? { path } : {}) });
  const oid = `obs:ga4:w:${pid}`;
  g.ensure(oid, 'Observation', slug, { source: 'ga4', metrics: { sessions, engagementRate: 0.5, keyEvents } });
  g.link('about', oid, pid);
}

function work(target: string | null, score = 0.47): Decision {
  return {
    id: `opp:${target}`,
    type: 'aeo-gap' as Decision['type'],
    subjectId: 'x',
    title: 'Add a fact box',
    score,
    action: '',
    reasons: [],
    evidence: [],
    themes: [],
    sources: [],
    tactic: 'fact-box',
    target,
  };
}

function graph() {
  const g = new GraphBuilder(SITE);
  // Site: 2,000 visits, 40 conversions (2%). The warranty page converts at 10%.
  page(g, 'warranty', 300, 30);
  page(g, 'compare-grinders', 1200, 6);
  page(g, 'descaling-guide', 500, 4);
  page(g, 'home', 0, 0, '/');
  return g;
}

describe('boostByPageValue', () => {
  it('ranks work on a page that converts above the site first, with the evidence', () => {
    const [warranty, guide] = boostByPageValue(
      [work(`https://${DOMAIN}/warranty`), work(`https://www.${DOMAIN}/blog/descaling-guide/`)],
      graph(),
      SITE,
      DOMAIN,
    );
    expect(warranty.score).toBeGreaterThan(0.47 + 0.1);
    expect(warranty.score).toBeLessThanOrEqual(0.47 + 0.15);
    expect(warranty.reasons.join(' ')).toMatch(/converts above the site/);
    expect(warranty.evidence[0].summary).toMatch(/^300 visits · 30 conversion events · 10\.0%/);
    expect(warranty.sources).toContain('ga4');
    // Below the site rate: only the traffic tie-break.
    expect(guide.score).toBeGreaterThan(0.47);
    expect(guide.score).toBeLessThan(0.47 + 0.05 + 1e-9);
    expect(guide.reasons).toEqual([]);
    expect(warranty.score).toBeGreaterThan(guide.score);
  });

  it('finds the home page by its path', () => {
    const g = new GraphBuilder(SITE);
    page(g, 'home', 400, 40, '/');
    page(g, 'faq', 600, 6, '/faq');
    const [home] = boostByPageValue([work(`https://${DOMAIN}/`)], g, SITE, DOMAIN);
    expect(home.evidence[0].summary).toMatch(/^400 visits/);
    expect(home.reasons.join(' ')).toMatch(/converts above the site/);
  });

  it('gives the busiest page the full tie-break and a quieter one less', () => {
    const [busy, quiet] = boostByPageValue(
      [work(`https://${DOMAIN}/compare-grinders`), work(`https://${DOMAIN}/descaling-guide`)],
      graph(),
      SITE,
      DOMAIN,
    );
    expect(busy.score).toBe(0.52);
    expect(quiet.score).toBeLessThan(busy.score);
  });

  it('leaves alone work with no page of ours, a page with no visits, and every page without GA4', () => {
    const others = boostByPageValue(
      [work(null), work(`https://rival.example/warranty`), work(`https://${DOMAIN}/new-page`)],
      graph(),
      SITE,
      DOMAIN,
    );
    expect(others.map((d) => d.score)).toEqual([0.47, 0.47, 0.47]);
    expect(others.every((d) => d.evidence.length === 0)).toBe(true);

    const noGa4 = new GraphBuilder(SITE);
    const [d] = boostByPageValue([work(`https://${DOMAIN}/warranty`)], noGa4, SITE, DOMAIN);
    expect(d.score).toBe(0.47);
  });
});

describe('what drove an action', () => {
  it('names AI answers alone AEO, search data alone SEO, and both AEO + SEO', () => {
    expect(driverOf(['aeo'])).toBe('aeo');
    expect(driverOf(['gsc', 'ga4'])).toBe('seo');
    expect(driverOf(['map', 'site'])).toBe('seo');
    expect(driverOf(['aeo', 'dataforseo'])).toBe('aeo+seo');
  });

  it('turns AI work into AEO + SEO when GA4 backs its page, or when it merges with search work', () => {
    const [boosted] = boostByPageValue([{ ...work(`https://${DOMAIN}/warranty`), sources: ['aeo'] }], graph(), SITE, DOMAIN);
    expect(driverOf(boosted.sources)).toBe('aeo+seo');

    const ai = { ...work(`https://${DOMAIN}/faq`), sources: ['aeo'], subject: 'page:faq' } as Decision;
    const search = { ...work(`https://${DOMAIN}/faq`, 0.6), id: 'opp:seo', sources: ['gsc'], subject: 'page:faq' } as Decision;
    const [merged] = mergeSameWork([ai, search]);
    expect(driverOf(merged.sources)).toBe('aeo+seo');
  });
});
