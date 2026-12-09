import { describe, it, expect } from 'vitest';
import { GraphBuilder } from '../graph.js';
import { checkInvariants } from '../invariants.js';
import { matchThemes, resolveBrand, loadOntologyMaps, seedMapObjects } from '../maps.js';
import { synthesizeDecisions } from '../../decisions/rules/seo.js';
import { pageOntId, observationOntId, themeOntId, brandOntId, channelOntId } from '../ids.js';

describe('ontology ids and maps (example-site)', () => {
  it('loads brand and theme maps', () => {
    const maps = loadOntologyMaps('example-site');
    expect(maps.brands.length).toBeGreaterThanOrEqual(4);
    expect(maps.themes.length).toBeGreaterThanOrEqual(4);
    expect(resolveBrand(maps, 'Steamwell')?.slug).toBe('steamwell');
    expect(resolveBrand(maps, 'https://grindhouse.example/foo')?.slug).toBe('grindhouse');
    expect(matchThemes(maps, 'my grinder gives a bitter shot')).toEqual(expect.arrayContaining(['grinders', 'technique']));
    expect(matchThemes(maps, 'best home espresso machine under $500')).toContain('machines');
  });
});

describe('graph invariants', () => {
  it('flags missing link endpoints', () => {
    const g = new GraphBuilder('test', null);
    g.ensure('site:test', 'Site', 'test');
    g.link('childOf', 'page:missing', 'site:test');
    const inv = checkInvariants(g.build());
    expect(inv.errors.some((e) => e.includes('missing from'))).toBe(true);
  });

  it('rejects merged gsc+ga4 metrics on one observation', () => {
    const g = new GraphBuilder('test', null);
    g.ensure('site:test', 'Site');
    g.ensure('obs:bad', 'Observation', 'bad', {
      source: 'gsc',
      metrics: { impressions: 1, sessions: 1 },
    });
    const inv = checkInvariants(g.build());
    expect(inv.errors.some((e) => e.includes('merges impressions'))).toBe(true);
  });
});

describe('synthesize from mini graph', () => {
  it('emits snippet-gap for high imp low ctr high eng', () => {
    const siteId = 'example-site';
    const maps = loadOntologyMaps(siteId);
    const g = new GraphBuilder(siteId, '2026-07-06_2026-08-03');
    seedMapObjects(g, maps, siteId);

    const slug = 'steamwell-alternatives-for-small-kitchens';
    const pid = pageOntId(siteId, slug);
    g.ensure(pid, 'Page', slug, { pageId: slug });
    g.link('expressesTheme', pid, themeOntId('machines'));
    g.link('expressesTheme', pid, themeOntId('technique'));

    const gscObs = observationOntId('gsc', '2026-07-06_2026-08-03', pid);
    g.ensure(gscObs, 'Observation', 'gsc', {
      source: 'gsc',
      windowId: '2026-07-06_2026-08-03',
      metrics: { impressions: 2000, clicks: 5, ctr: 0.002, position: 7.5 },
    });
    g.link('about', gscObs, pid);

    const gaObs = observationOntId('ga4', '2026-07-06_2026-08-03', pid);
    g.ensure(gaObs, 'Observation', 'ga4', {
      source: 'ga4',
      windowId: '2026-07-06_2026-08-03',
      metrics: {
        sessions: 12,
        engagedSessions: 8,
        engagementRate: 0.55,
        keyEvents: 0,
        bounceRate: 0.4,
        avgSessionDuration: 60,
      },
    });
    g.link('about', gaObs, pid);

    // The same theme appears in a Reddit thread and a competitor page: that is the cross-channel decision.
    const thread = 'asset:reddit:test1';
    g.ensure(thread, 'ContentAsset', 'my shots taste sour', { assetKind: 'reddit_item', platform: 'reddit' });
    g.link('expressesTheme', thread, themeOntId('technique'));
    const rival = 'asset:web:test1';
    g.ensure(rival, 'ContentAsset', 'Steamwell dialing-in guide', { assetKind: 'web_page', platform: 'web' });
    g.link('ownedBy', rival, brandOntId('steamwell'));
    g.link('expressesTheme', rival, themeOntId('technique'));

    const inv = checkInvariants(g.build());
    expect(inv.errors).toEqual([]);

    const decisions = synthesizeDecisions(g, siteId, '2026-07-06_2026-08-03');
    const types = decisions.map((d) => d.type);
    expect(types).toContain('snippet-gap');
    // snippet-gap supersedes ctr-waste for the same page (same optimize-meta action)
    expect(types).not.toContain('ctr-waste');
    expect(types).toContain('competitive-messaging');

    const snippet = decisions.find((d) => d.type === 'snippet-gap');
    expect(snippet!.sources).toEqual(expect.arrayContaining(['gsc', 'ga4']));
    expect(snippet!.score).toBeGreaterThan(0.8);
  });
});

describe('ads, social and attribution sources', () => {
  const siteId = 'example-site';
  const win = '2026-07-06_2026-08-03';
  const seeded = () => {
    const g = new GraphBuilder(siteId, win);
    seedMapObjects(g, loadOntologyMaps(siteId), siteId);
    return g;
  };

  it('reads theme labels from the maps for ad, social and cross-channel decisions', () => {
    const g = seeded();
    for (const n of [1, 2]) {
      const ad = `asset:meta_ad:t${n}`;
      g.ensure(ad, 'ContentAsset', 'pre-infusion tips', { assetKind: 'ad', platform: 'meta_ads' });
      g.link('ownedBy', ad, brandOntId('steamwell'));
      g.link('expressesTheme', ad, themeOntId('technique'));
    }
    for (const [i, eng] of [500, 300].entries()) {
      const post = `asset:social:t${i}`;
      g.ensure(post, 'ContentAsset', 'dial in your shot', { assetKind: 'organic_post', platform: 'tiktok', username: 'steamwell', metrics: { engagement: eng } });
      g.link('expressesTheme', post, themeOntId('technique'));
    }
    const thread = 'asset:reddit:t1';
    g.ensure(thread, 'ContentAsset', 'sour shots', { assetKind: 'reddit_item', platform: 'reddit' });
    g.link('expressesTheme', thread, themeOntId('technique'));

    const ds = synthesizeDecisions(g, siteId, win);
    const titles = ds.map((d) => d.title);
    expect(titles).toContain('Counter paid "Technique" messaging in organic');
    expect(titles.some((t) => t.startsWith('Creative angle: competitors\' top "Technique" posts'))).toBe(true);
    expect(titles).toContain('Own the "Technique" narrative across SEO + AEO');
    expect(ds.find((d) => d.title.startsWith('Counter paid'))?.sources).toEqual(['ads']);
  });

  it('judges channels on conversions per new user against the site rate', () => {
    const g = seeded();
    const mk = (name: string, cls: string, newUsers: number, conversions: number) => {
      const ch = channelOntId(name);
      g.ensure(ch, 'Channel', name, { channel: name, class: cls });
      const obs = observationOntId('singular', win, ch);
      g.ensure(obs, 'Observation', name, { source: 'singular', windowId: win, metrics: { newUsers, conversions, registrations: null } });
      g.link('about', obs, ch);
    };
    mk('google', 'search', 1000, 300);
    mk('direct', 'direct', 1000, 40);
    mk('chatgpt.com', 'ai-assistant', 1000, 10);
    const ds = synthesizeDecisions(g, siteId, win);
    expect(ds.find((d) => d.type === 'channel-yield')?.title).toMatch(/^Grow google/);
    expect(ds.filter((d) => d.type === 'conversion-gap').map((d) => d.title).some((t) => t.startsWith("chatgpt.com visitors don't convert"))).toBe(true);
  });

  it('uses attributed all-channel sessions for a page when the seed is reliable, else GA4 key events', () => {
    const g = seeded();
    const slug = 'espresso-basics';
    const pid = pageOntId(siteId, slug);
    g.ensure(pid, 'Page', slug, { pageId: slug });
    const ga = observationOntId('ga4', win, pid);
    g.ensure(ga, 'Observation', 'ga4', { source: 'ga4', windowId: win, metrics: { sessions: 400, engagedSessions: 200, engagementRate: 0.5, keyEvents: 0 } });
    g.link('about', ga, pid);
    const ds = synthesizeDecisions(g, siteId, win);
    // Only one page: the site rate is this page's own, so no gap against itself.
    expect(ds.some((d) => d.type === 'conversion-gap')).toBe(false);
  });
});
