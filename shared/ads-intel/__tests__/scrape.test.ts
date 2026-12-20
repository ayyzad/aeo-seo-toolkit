import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useAlexandriaFetch, type AlexandriaCall } from '../../lib/alexandria.js';
import { clearIntelCache } from '../../lib/intel-cache.js';
import { adsCallCredits, buildMetaAdsInput, loadAdsIntelConfig, planAdsCalls, scrapeAdsIntel } from '../scrape.js';

// Recorded shapes, built from the Adyntel contracts' field lists (Meta: results[] with snapshot;
// Google: ads[] with variants). Field contents beyond the list follow the Meta Ad Library's own shape.
const metaPage = {
  page_id: '1001', country_code: 'US', continuation_token: null, number_of_ads: 2, is_result_complete: true,
  results: [
    {
      ad_archive_id: '555', page_id: '1001', page_name: 'Steamwell', is_active: true, publisher_platform: ['facebook', 'instagram'],
      start_date: 1765000000,
      snapshot: {
        body: { text: 'Cafe-quality espresso at home. 30-day returns.' }, title: 'Steamwell Duo', cta_text: 'Shop now',
        link_url: 'https://steamwell.example/duo', images: [{ original_image_url: 'https://cdn.example/a.jpg' }],
      },
    },
    { ad_archive_id: '556', page_id: '1001', page_name: 'Steamwell', is_active: true, snapshot: {} },
  ],
};
const googlePage = {
  continuation_token: null, country_code: 'US', total_ad_count: 1,
  ads: [
    {
      advertiser_id: 'AR01', advertiser_name: 'Steamwell Inc', creative_id: 'CR01', format: 'text',
      start: '2025-11-01', last_seen: '2025-12-15',
      original_url: 'https://adstransparency.google.com/advertiser/AR01/creative/CR01',
      variants: [{ content: '<div>Steamwell espresso machines — free shipping</div>', height: 0, width: 0 }],
    },
  ],
};

const DIR = mkdtempSync(join(tmpdir(), 'ads-scrape-test-'));
process.env.INTEL_CACHE_DIR = join(DIR, 'cache');
const sent: AlexandriaCall[] = [];

beforeAll(() => {
  mkdirSync(join(DIR, 'sites', 'brewline'), { recursive: true });
  writeFileSync(
    join(DIR, 'sites', 'brewline', 'ads-intel.json'),
    JSON.stringify({
      maxAdsPerAdvertiser: 20,
      country: 'US',
      advertisers: [
        { id: 'steamwell', name: 'Steamwell', domains: ['www.steamwell.example'] },
        { id: 'grindhouse', name: 'Grindhouse', metaSearch: 'Grindhouse coffee' },
      ],
    }),
  );
  vi.spyOn(process, 'cwd').mockReturnValue(DIR);
  vi.stubEnv('FIRECRAWL_API_KEY', 'test');
  useAlexandriaFetch(async (body: any) => {
    sent.push(...body.alexandria);
    return {
      status: 200,
      json: { data: { alexandria: body.alexandria.map((c: AlexandriaCall) => ({ data: c.capability === 'google/ads' ? googlePage : metaPage })) } },
    };
  });
});

afterEach(() => clearIntelCache({ all: true }));
afterAll(() => {
  useAlexandriaFetch();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(DIR, { recursive: true, force: true });
});

describe('ads calls', () => {
  it('looks advertisers up by bare domain, or Facebook page, and prices Google copy text', () => {
    const config = loadAdsIntelConfig('brewline');
    const calls = planAdsCalls(config, config.advertisers, ['meta', 'google']);
    // Grindhouse has no domain: nothing to look up.
    expect(calls).toEqual([
      { provider: 'adyntel', capability: 'meta-ads/library/advertiser', options: { company_domain: 'steamwell.example', country_code: 'US' } },
      { provider: 'adyntel', capability: 'google/ads', options: { company_domain: 'steamwell.example', extract_text: true } },
    ]);
    expect(calls.map(adsCallCredits)).toEqual([5, 10]);
    expect(buildMetaAdsInput({ id: 'g', name: 'Grindhouse', facebookUrl: 'https://www.facebook.com/grindhouse' }, config)?.options)
      .toEqual({ facebook_url: 'https://www.facebook.com/grindhouse', country_code: 'US' });
  });
});

describe('scrapeAdsIntel via Firecrawl', () => {
  it('maps Meta and Google pages into CompetitorAd', async () => {
    sent.length = 0;
    const snap = await scrapeAdsIntel({ siteId: 'brewline', themeMatcher: (t) => (/returns|shipping/i.test(t) ? ['risk-free'] : []) });
    expect(sent.length).toBe(2);
    expect(snap.meta).toMatchObject({ source: 'firecrawl', advertisersScraped: 2, advertisersFailed: 0 });

    const meta = snap.ads.find((a) => a.platform === 'meta')!;
    expect(meta).toMatchObject({
      id: 'meta:555', pageName: 'Steamwell', headline: 'Steamwell Duo', body: 'Cafe-quality espresso at home. 30-day returns.',
      cta: 'Shop now', landingUrl: 'https://steamwell.example/duo', imageUrl: 'https://cdn.example/a.jpg', isActive: true,
      themes: ['risk-free'],
    });
    expect(meta.startDate).toBe(new Date(1765000000 * 1000).toISOString());
    // The empty creative has no copy and no landing: dropped.
    expect(snap.ads.filter((a) => a.platform === 'meta').length).toBe(1);

    const google = snap.ads.find((a) => a.platform === 'google')!;
    expect(google).toMatchObject({
      id: 'google:CR01', pageName: 'Steamwell Inc', body: 'Steamwell espresso machines — free shipping',
      startDate: '2025-11-01', endDate: '2025-12-15', themes: ['risk-free'],
    });
    expect(google.landingUrl).toBeUndefined();
  });

  it('serves a rerun from the cache; --force re-spends', async () => {
    await scrapeAdsIntel({ siteId: 'brewline', platforms: ['meta'] });
    sent.length = 0;
    await scrapeAdsIntel({ siteId: 'brewline', platforms: ['meta'] });
    expect(sent.length).toBe(0);
    await scrapeAdsIntel({ siteId: 'brewline', platforms: ['meta'], force: true });
    expect(sent.length).toBe(1);
  });
});
