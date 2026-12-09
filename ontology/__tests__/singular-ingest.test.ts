import { describe, it, expect } from 'vitest';
import { GraphBuilder } from '../graph.js';
import { checkInvariants } from '../invariants.js';
import { loadOntologyMaps, seedMapObjects } from '../maps.js';
import { synthesizeDecisions } from '../../decisions/rules/seo.js';
import { observationOntId, pageOntId } from '../ids.js';
import {
  channelClass,
  ingestSingularSnapshot,
  landingPageId,
  conversionsReliable,
  type SingularSeed,
} from '../ingest/singular.js';
import { proportion } from '../../shared/seo/proportion.js';

const SITE = 'example-site';
const WIN = '2026-09-25_2026-10-01';

function seed(over: Partial<SingularSeed> = {}): SingularSeed {
  const row = (channel: string, newUsers: number, installs: number, registrations: number | null) => ({
    channel,
    newUsers,
    storeTaps: 0,
    clicks: installs * 10,
    installs,
    registrations,
    userToInstall: proportion(installs, newUsers),
  });
  const page = (path: string, sessions: number, storeTaps: number) => ({
    path,
    sessions,
    storeTaps,
    tapRate: proportion(storeTaps, sessions),
  });
  return {
    health: 'ok',
    keyEvent: 'app_store_button_tap',
    // The key event is known to have read ~0 before this day (a tag was rebuilt).
    conversionsReliableFrom: '2026-09-25',
    manifest: { window: { start: '2026-09-25', end: '2026-10-01' } },
    funnel: {
      rows: [
        row('chatgpt.com', 60, 12, 8),
        row('google', 400, 10, 6),
        row('facebook', 400, 0, 0),
        row('bing', 10, 0, null), // below MIN_RATE_SAMPLE: never a decision
      ],
      totals: { newUsers: 870, storeTaps: 0, clicks: 220, installs: 22, registrations: 14 },
    },
    landingPages: [
      page('/', 400, 20),
      page('/blog/steamwell-alternatives-for-small-kitchens', 120, 18),
      page('/blog/how-to-descale-an-espresso-machine', 150, 0),
      page('/refer/ABC123', 40, 10),
      page('(not set)', 30, 0),
    ],
    ...over,
  };
}

function build(snap: SingularSeed) {
  const g = new GraphBuilder(SITE, WIN);
  seedMapObjects(g, loadOntologyMaps(SITE), SITE);
  ingestSingularSnapshot(g, SITE, snap);
  return g;
}

describe('singular seed helpers', () => {
  it('classifies channels by the lever that grows them', () => {
    expect(channelClass('chatgpt.com')).toBe('ai-assistant');
    expect(channelClass('perplexity.ai')).toBe('ai-assistant');
    expect(channelClass('google')).toBe('search');
    expect(channelClass('bing')).toBe('search');
    expect(channelClass('facebook')).toBe('social');
    expect(channelClass('x')).toBe('social');
    expect(channelClass('direct')).toBe('direct');
    expect(channelClass('beanforum.example')).toBe('referral');
  });

  it('maps landing paths onto the SEO seed page ids and skips what is not content', () => {
    expect(landingPageId('/blog/some-post')).toBe('some-post');
    expect(landingPageId('/')).toBe('home');
    expect(landingPageId('/faq')).toBe('faq');
    expect(landingPageId('/refer/ABC123')).toBe('');
    expect(landingPageId('/promo/x', ['/promo/'])).toBe('');
    expect(landingPageId('/go')).toBe('');
    expect(landingPageId('(not set)')).toBe('');
  });

  it('treats conversions before the key-event repair as unreliable, and trusts all when no date is set', () => {
    const from = '2026-09-25';
    expect(conversionsReliable({ conversionsReliableFrom: from, manifest: { window: { start: '2026-09-17', end: '2026-09-23' } } })).toBe(false);
    expect(conversionsReliable({ conversionsReliableFrom: from, manifest: { window: { start: from, end: '2026-10-01' } } })).toBe(true);
    expect(conversionsReliable({ manifest: { window: { start: '2020-01-01', end: '2020-01-07' } } })).toBe(true);
  });
});

describe('singular ingest', () => {
  it('writes page and channel observations that pass the invariants', () => {
    const g = build(seed());
    expect(checkInvariants(g.build()).errors).toEqual([]);
    const blog = pageOntId(SITE, 'steamwell-alternatives-for-small-kitchens');
    expect(g.get(observationOntId('singular', WIN, blog))?.props.metrics).toEqual({
      allChannelSessions: 120,
      conversions: 18,
    });
    expect(g.has('channel:chatgpt.com')).toBe(true);
    expect(g.has(pageOntId(SITE, 'abc123'))).toBe(false);
  });

  it('ignores a failed run', () => {
    const g = build(seed({ health: 'failed' }));
    expect(g.objectsOfType('Channel')).toHaveLength(0);
  });
});

describe('singular decisions', () => {
  it('flags a channel that installs above the site as channel-yield and a leaky one as conversion-gap', () => {
    const d = synthesizeDecisions(build(seed()), SITE, WIN);
    const grow = d.find((x) => x.type === 'channel-yield');
    expect(grow?.subjectId).toBe('channel:chatgpt.com');
    expect(grow?.action).toBe('grow-channel:ai-assistant');
    const leak = d.find((x) => x.type === 'conversion-gap' && x.subjectId === 'channel:facebook');
    expect(leak).toBeDefined();
    // google is around the site rate; bing is too small to judge
    expect(d.some((x) => x.subjectId === 'channel:google')).toBe(false);
    expect(d.some((x) => x.subjectId === 'channel:bing')).toBe(false);
  });

  it('flags a page with plenty of visits and no taps', () => {
    const d = synthesizeDecisions(build(seed()), SITE, WIN);
    const gap = d.find(
      (x) => x.type === 'conversion-gap' && x.subjectId === pageOntId(SITE, 'how-to-descale-an-espresso-machine'),
    );
    expect(gap?.action).toBe('cta-placement');
    expect(gap?.sources).toContain('singular');
  });

  it('ranks a page that converts above the site higher than the same page without taps', () => {
    const slug = 'steamwell-alternatives-for-small-kitchens';
    const withSeo = (snap: SingularSeed) => {
      const g = build(snap);
      const pid = pageOntId(SITE, slug);
      g.ensure(pid, 'Page', slug, { pageId: slug });
      const gsc = observationOntId('gsc', WIN, pid);
      g.ensure(gsc, 'Observation', 'gsc', { source: 'gsc', metrics: { impressions: 2000, clicks: 5, ctr: 0.002, position: 7 } });
      g.link('about', gsc, pid);
      const ga = observationOntId('ga4', WIN, pid);
      g.ensure(ga, 'Observation', 'ga4', {
        source: 'ga4',
        metrics: { sessions: 30, engagementRate: 0.6, keyEvents: 0 },
      });
      g.link('about', ga, pid);
      return synthesizeDecisions(g, SITE, WIN).find((x) => x.type === 'snippet-gap' && x.subjectId === pid)!;
    };
    const valued = withSeo(seed());
    const stale = withSeo(seed({ manifest: { window: { start: '2026-09-17', end: '2026-09-23' } } }));
    expect(valued.score).toBeGreaterThan(stale.score);
    expect(valued.reasons.join(' ')).toMatch(/Converts above the site/);
    expect(stale.sources).not.toContain('singular');
  });

  it('draws no page conclusions from a pre-repair window', () => {
    const d = synthesizeDecisions(
      build(seed({ manifest: { window: { start: '2026-09-17', end: '2026-09-23' } } })),
      SITE,
      WIN,
    );
    expect(d.some((x) => x.type === 'conversion-gap' && x.subjectId.startsWith('page:'))).toBe(false);
  });
});

describe('app-store ingest', () => {
  it('adds App Store sources as app-store channels, and ignores a degraded run', async () => {
    const { ingestAppStoreSnapshot, appStoreChannel } = await import('../ingest/app-store.js');
    expect(appStoreChannel('App Store search')).toBe('app-store-search');
    expect(appStoreChannel('Web referrer')).toBe('app-store-web-referrer');
    const snap = {
      health: 'ok' as const,
      manifest: { window: { start: '2026-09-25', end: '2026-10-01' } },
      sources: [{ source: 'App Store search', firstTimeDownloads: 40, redownloads: 5, impressions: 900, productPageViews: 120 }],
    };
    const g = new GraphBuilder(SITE, WIN);
    seedMapObjects(g, loadOntologyMaps(SITE), SITE);
    ingestAppStoreSnapshot(g, SITE, snap);
    expect(g.get('channel:app-store-search')?.props.class).toBe('app-store');
    expect(checkInvariants(g.build()).errors).toEqual([]);
    // No newUsers: never judged by the website channel rules.
    expect(synthesizeDecisions(g, SITE, WIN).some((d) => d.subjectId === 'channel:app-store-search')).toBe(false);

    const g2 = new GraphBuilder(SITE, WIN);
    seedMapObjects(g2, loadOntologyMaps(SITE), SITE);
    ingestAppStoreSnapshot(g2, SITE, { ...snap, health: 'degraded' as const });
    expect(g2.objectsOfType('Channel')).toHaveLength(0);
  });
});

describe('session sources in the ontology', () => {
  it('adds session-only channels and never judges a bot-like one', () => {
    const snap = seed({
      sessionSources: [
        { channel: 'beanforum.example', sessions: 28, engagedSessions: 23, storeTaps: 13, referralCodes: ['BREW42'], flags: ['referral-link'] },
        // Same name as a funnel row that would otherwise read as a leaky channel.
        { channel: 'facebook', sessions: 400, engagedSessions: 0, storeTaps: 0, referralCodes: [], flags: ['bot-like'] },
      ],
    });
    const g = build(snap);
    expect(checkInvariants(g.build()).errors).toEqual([]);
    expect(g.get('channel:beanforum.example')?.props.referralCodes).toEqual(['BREW42']);
    const d = synthesizeDecisions(g, SITE, WIN);
    expect(d.some((x) => x.subjectId === 'channel:facebook')).toBe(false);
    expect(d.some((x) => x.subjectId === 'channel:beanforum.example')).toBe(false); // no first-touch new users to judge
    expect(d.find((x) => x.type === 'channel-yield')?.subjectId).toBe('channel:chatgpt.com');
  });
});
