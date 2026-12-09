/**
 * The optional competitor ads and social sources: snapshot -> ingest -> theme links -> the counts
 * the decision rules read (decisions/rules/seo.ts, themeAssetCounts). Theme codes come from
 * sites/example-site/ontology/maps/themes.json.
 */
import { describe, expect, it } from 'vitest';
import { GraphBuilder } from '../graph.js';
import { loadOntologyMaps, seedMapObjects } from '../maps.js';
import { brandOntId, themeOntId } from '../ids.js';
import { ingestAdsSnapshot } from '../ingest/ads.js';
import { ingestSocialSnapshot } from '../ingest/social.js';
import { synthesizeDecisions } from '../../decisions/rules/seo.js';
import { normalizeApifyItem } from '../../shared/social/normalize.js';
import { buildSocialSnapshot } from '../../shared/social/snapshot.js';
import { buildCompetitiveThemes } from '../../shared/ads-intel/normalize.js';
import type { AdsIntelSnapshot, CompetitorAd } from '../../shared/ads-intel/types.js';
import type { SocialAccountConfig } from '../../shared/social/types.js';

const siteId = 'example-site';
const win = '2026-07-06_2026-08-03';
const maps = loadOntologyMaps(siteId);

const seeded = () => {
  const g = new GraphBuilder(siteId, win);
  seedMapObjects(g, maps, siteId);
  return g;
};

const ad = (id: string, advertiserName: string, text: string, over: Partial<CompetitorAd> = {}): CompetitorAd => ({
  id: `meta:${id}`,
  platform: 'meta',
  advertiserId: advertiserName.toLowerCase(),
  advertiserName,
  role: 'competitor',
  headline: text,
  linkedPageIds: [],
  // A snapshot written by the scraper stores theme codes; these tests leave them empty on
  // purpose where they show the ingest reading the copy against today's themes.json.
  themes: [],
  ...over,
});

const adsSnapshot = (ads: CompetitorAd[]): AdsIntelSnapshot => ({
  meta: {
    siteId,
    generatedAt: '2026-08-01T00:00:00.000Z',
    source: 'apify',
    schemaVersion: 1,
    advertisersScraped: 3,
    advertisersFailed: 0,
    platforms: ['meta'],
  },
  ads,
  byAdvertiser: [],
  competitiveThemes: buildCompetitiveThemes(ads),
  angles: [],
});

const steamwellTt: SocialAccountConfig = { id: 'steamwell-tiktok', role: 'competitor', platform: 'tiktok', username: 'steamwell_coffee', brand: 'Steamwell' };
const brewlineIg: SocialAccountConfig = { id: 'brewline-instagram', role: 'own', platform: 'instagram', username: 'brewline', brand: 'Brewline' };

const themeLinks = (g: GraphBuilder, code: string) =>
  g.linksOfType('expressesTheme').filter((l) => l.to === themeOntId(code)).map((l) => l.from);

describe('ads ingest', () => {
  const ads = [
    ad('1', 'Steamwell', 'Dial in your grinder for a better shot', { landingUrl: 'https://steamwell.example/grinder' }),
    ad('2', 'Cuppa & Co', 'A burr grinder that never clogs'),
    ad('3', 'Grindhouse', 'Fresh beans on subscription'),
    // Our own ad: ingested and themed, but never evidence about competitors.
    ad('own', 'Brewline', 'Our grinder is built for small kitchens', { role: 'own' }),
  ];

  it('makes ad assets, links the advertiser brand, and links themes read from the current themes.json', () => {
    const g = seeded();
    ingestAdsSnapshot(g, siteId, adsSnapshot(ads), maps);
    const assets = g.objectsOfType('ContentAsset').filter((o) => o.props.assetKind === 'ad');
    expect(assets).toHaveLength(4);
    expect(g.linksOfType('ownedBy').some((l) => l.from === 'asset:meta_ad:meta:1' && l.to === brandOntId('steamwell'))).toBe(true);
    // The stored snapshot had no theme codes: they were derived from the copy.
    expect(themeLinks(g, 'grinders')).toHaveLength(3);
    expect(themeLinks(g, 'beans')).toHaveLength(1);
  });

  it('ignores stored theme codes the site no longer defines', () => {
    const g = seeded();
    ingestAdsSnapshot(g, siteId, adsSnapshot([ad('x', 'Steamwell', 'Plain copy', { themes: ['retired-theme'] })]), maps);
    expect(g.linksOfType('expressesTheme')).toHaveLength(0);
  });

  it('feeds "counter paid messaging" once two competitor ads push a theme, and ignores our own ads', () => {
    const g = seeded();
    ingestAdsSnapshot(g, siteId, adsSnapshot(ads), maps);
    const ds = synthesizeDecisions(g, siteId, win);
    const counter = ds.find((d) => d.title === 'Counter paid "Grinders" messaging in organic');
    expect(counter?.type).toBe('competitive-messaging');
    expect(counter?.sources).toEqual(['ads']);
    // 2 competitor ads, not 3: the own ad is excluded from the count.
    expect(counter?.evidence[0].summary).toBe('2 ads express the "Grinders" theme');
    expect(ds.some((d) => d.title === 'Counter paid "Beans and subscriptions" messaging in organic')).toBe(false);
  });

  it('turns ads silence into evidence: community pain on a theme no competitor ad touches', () => {
    const g = seeded();
    ingestAdsSnapshot(g, siteId, adsSnapshot(ads), maps);
    for (const n of [1, 2]) {
      const thread = `asset:reddit:t${n}`;
      g.ensure(thread, 'ContentAsset', 'my shots taste sour', { assetKind: 'reddit_item', platform: 'reddit' });
      g.link('expressesTheme', thread, themeOntId('technique'));
    }
    const ds = synthesizeDecisions(g, siteId, win);
    const pain = ds.find((d) => d.type === 'community-pain');
    expect(pain?.sources).toEqual(['reddit']);
    expect(pain?.evidence.some((e) => e.source === 'ads' && e.summary === '0 of 3 competitor ads express "Technique"')).toBe(true);
  });

  it('supports the white-space rule: discussed by the community, absent from competitor pages and ads', () => {
    const g = seeded();
    ingestAdsSnapshot(g, siteId, adsSnapshot(ads), maps);
    const thread = 'asset:reddit:t1';
    g.ensure(thread, 'ContentAsset', 'sour shots', { assetKind: 'reddit_item', platform: 'reddit' });
    g.link('expressesTheme', thread, themeOntId('technique'));
    for (let i = 0; i < 5; i++) {
      g.ensure(`asset:web:p${i}`, 'ContentAsset', `Steamwell page ${i}`, { assetKind: 'web_page', platform: 'web' });
    }
    const ds = synthesizeDecisions(g, siteId, win);
    const white = ds.find((d) => d.type === 'white-space-angle');
    expect(white?.title).toBe('White-space angle: Technique');
    expect(white?.sources).toEqual(['exa', 'reddit', 'ads']);
  });
});

describe('social ingest', () => {
  const post = (id: string, text: string, likes: number, account = steamwellTt) =>
    normalizeApifyItem({ id, diggCount: likes, commentCount: 0, shareCount: 0, playCount: likes * 20, text, webVideoUrl: `https://www.tiktok.com/@${account.username}/video/${id}` }, account)!;

  const posts = [
    post('a', 'Why your shot tastes sour: tamp level and dose', 500),
    post('b', 'Pre-infusion explained, in 30 seconds', 300),
    post('c', 'New colours for the Pro machine', 40),
    // Our own post on the same theme: kept in the graph, not evidence about competitors.
    normalizeApifyItem({ id: 'o', likesCount: 900, commentsCount: 10, caption: 'Dose and extraction, our way' }, brewlineIg)!,
  ];
  const snap = buildSocialSnapshot({ siteId, posts, accounts: [steamwellTt, brewlineIg], accountsFailed: 0 });

  it('makes organic_post assets with metrics, brand links and theme links from caption text', () => {
    const g = seeded();
    ingestSocialSnapshot(g, siteId, snap, maps);
    const assets = g.objectsOfType('ContentAsset').filter((o) => o.props.assetKind === 'organic_post');
    expect(assets).toHaveLength(4);
    expect(themeLinks(g, 'technique')).toHaveLength(3);
    expect(themeLinks(g, 'machines')).toHaveLength(0); // "Pro machine" is not "espresso machine"
    expect(g.linksOfType('aboutBrand').some((l) => l.to === brandOntId('steamwell'))).toBe(true);
    expect(g.linksOfType('ownedBy').some((l) => l.to === brandOntId('brewline'))).toBe(true);
  });

  it('feeds the creative-angle rule with the best-engaged competitor posts, never our own', () => {
    const g = seeded();
    ingestSocialSnapshot(g, siteId, snap, maps);
    const ds = synthesizeDecisions(g, siteId, win);
    const angle = ds.find((d) => d.title.startsWith('Creative angle: competitors\' top "Technique" posts'));
    expect(angle?.type).toBe('competitive-messaging');
    expect(angle?.sources).toEqual(['social']);
    expect(angle?.title).toContain('(500 engagement)');
    expect(angle?.evidence).toHaveLength(2);
    expect(angle?.evidence.every((e) => !e.summary.includes('Dose and extraction'))).toBe(true);
  });

  it('stays quiet when competitor posts are too few or earn too little', () => {
    const g = seeded();
    ingestSocialSnapshot(g, siteId, buildSocialSnapshot({ siteId, posts: [posts[0]], accounts: [steamwellTt], accountsFailed: 0 }), maps);
    expect(synthesizeDecisions(g, siteId, win).some((d) => d.title.startsWith('Creative angle'))).toBe(false);
  });
});

describe('both sources together', () => {
  it('make a theme a cross-channel decision when ads and community both carry it', () => {
    const g = seeded();
    ingestAdsSnapshot(g, siteId, adsSnapshot([
      ad('1', 'Steamwell', 'Dial in your grinder', { landingUrl: 'https://steamwell.example' }),
      ad('2', 'Grindhouse', 'The burr grinder for home'),
    ]), maps);
    const thread = 'asset:reddit:t1';
    g.ensure(thread, 'ContentAsset', 'which grinder?', { assetKind: 'reddit_item', platform: 'reddit' });
    g.link('expressesTheme', thread, themeOntId('grinders'));
    const ds = synthesizeDecisions(g, siteId, win);
    const cross = ds.find((d) => d.title === 'Own the "Grinders" narrative across SEO + AEO');
    expect(cross?.sources).toEqual(expect.arrayContaining(['reddit', 'ads']));
  });
});
