import chalk from 'chalk';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runActorAndGetItems } from '../lib/apify.js';
import { getSiteDir } from '../sites/registry.js';
import { loadOntologyMaps, matchThemes } from '../../ontology/maps.js';
import {
  adBelongsToAdvertiser,
  buildCompetitiveThemes,
  deriveAdAngles,
  normalizeAd,
  type ThemeMatcher,
} from './normalize.js';
import type {
  AdPlatform,
  AdsIntelConfig,
  AdsIntelSnapshot,
  CompetitorAd,
  AdsIntelAdvertiser,
} from './types.js';

const DEFAULTS: AdsIntelConfig = {
  actors: {
    meta: 'curious_coder/facebook-ads-library-scraper',
    google: 'curious_coder/google-ads-scraper',
  },
  maxAdsPerAdvertiser: 20,
  country: 'US',
  advertisers: [],
};

export function loadAdsIntelConfig(siteId: string): AdsIntelConfig {
  const path = resolve(getSiteDir(siteId), 'ads-intel.json');
  if (!existsSync(path)) return { ...DEFAULTS };
  const raw = JSON.parse(readFileSync(path, 'utf-8')) as Partial<AdsIntelConfig>;
  return {
    ...DEFAULTS,
    ...raw,
    actors: { ...DEFAULTS.actors, ...raw.actors },
    advertisers: (raw.advertisers || []).map((a) => ({
      ...a,
      enabled: a.enabled !== false,
      role: a.role === 'own' ? 'own' : 'competitor',
    })),
  };
}

export function buildMetaAdsInput(
  advertiser: AdsIntelAdvertiser,
  config: AdsIntelConfig,
): Record<string, unknown> {
  const search = advertiser.metaSearch || advertiser.name;
  // Meta Ad Library search URL — curious_coder actor expects { url } objects
  const libraryUrl =
    `https://www.facebook.com/ads/library/?active_status=active&ad_type=all` +
    `&country=${config.country}&q=${encodeURIComponent(search)}` +
    `&search_type=keyword_unordered&media_type=all`;
  return {
    urls: [{ url: libraryUrl }],
    count: config.maxAdsPerAdvertiser,
    scrapeAdDetails: true,
    'scrapePageAds.activeStatus': 'active',
  };
}

export function buildGoogleAdsInput(
  advertiser: AdsIntelAdvertiser,
  config: AdsIntelConfig,
): Record<string, unknown> {
  const search = advertiser.googleSearch || advertiser.name;
  // Flexible input — many Google Ads Transparency actors accept domain or advertiser name
  const domain = advertiser.domains?.[0];
  return {
    startUrls: domain
      ? [{ url: `https://adstransparency.google.com/?region=${config.country}&domain=${domain}` }]
      : [{ url: `https://adstransparency.google.com/?region=${config.country}&text=${encodeURIComponent(search)}` }],
    maxItems: config.maxAdsPerAdvertiser,
    advertiserName: search,
    domain: domain,
    region: config.country,
  };
}

export async function scrapeAdsIntel(opts: {
  siteId: string;
  platforms?: AdPlatform[];
  advertiserIds?: string[];
  verbose?: boolean;
  /** Bypass Apify intel-cache */
  force?: boolean;
  /** Override the theme matcher (default: the site's ontology/maps/themes.json). */
  themeMatcher?: ThemeMatcher;
}): Promise<AdsIntelSnapshot> {
  const config = loadAdsIntelConfig(opts.siteId);
  // Theme codes are the site's own: sites/<id>/ontology/maps/themes.json.
  const maps = loadOntologyMaps(opts.siteId);
  const themeMatcher: ThemeMatcher = opts.themeMatcher ?? ((text) => matchThemes(maps, text));
  const platforms: AdPlatform[] = opts.platforms?.length
    ? opts.platforms
    : ['meta', 'google'];

  let advertisers = config.advertisers.filter((a) => a.enabled !== false);
  if (opts.advertiserIds?.length) {
    const set = new Set(opts.advertiserIds);
    advertisers = advertisers.filter((a) => set.has(a.id));
  }

  const ads: CompetitorAd[] = [];
  const seen = new Set<string>();
  let scraped = 0;
  let failed = 0;

  for (const advertiser of advertisers) {
    for (const platform of platforms) {
      const searchKey =
        platform === 'meta' ? advertiser.metaSearch : advertiser.googleSearch;
      if (!searchKey && !advertiser.domains?.length) continue;

      const actorId = platform === 'meta' ? config.actors.meta : config.actors.google;
      const input =
        platform === 'meta'
          ? buildMetaAdsInput(advertiser, config)
          : buildGoogleAdsInput(advertiser, config);

      if (opts.verbose) {
        console.log(
          chalk.dim(`  ${platform} ads: ${advertiser.name} (${actorId})…`),
        );
      }

      try {
        const { items } = await runActorAndGetItems<Record<string, unknown>>(
          actorId,
          input,
          {
            itemLimit: config.maxAdsPerAdvertiser * 2,
            timeoutMs: 10 * 60 * 1000,
            force: opts.force,
            verbose: opts.verbose,
          },
        );

        let count = 0;
        let droppedNoise = 0;
        for (const raw of items) {
          const ad = normalizeAd(platform, raw, advertiser, themeMatcher);
          if (!ad || seen.has(ad.id)) continue;
          if (!adBelongsToAdvertiser(ad, advertiser)) {
            droppedNoise++;
            continue;
          }
          seen.add(ad.id);
          ads.push(ad);
          count++;
        }
        scraped++;
        if (opts.verbose) {
          const noise =
            droppedNoise > 0 ? chalk.yellow(`, dropped ${droppedNoise} off-brand`) : '';
          console.log(chalk.dim(`    → ${count} ads from ${items.length} rows`) + noise);
        }
      } catch (err: any) {
        failed++;
        if (opts.verbose) {
          console.log(
            chalk.yellow(
              `    ✗ ${advertiser.id}/${platform}: ${String(err.message || err).slice(0, 140)}`,
            ),
          );
        }
      }
    }
  }

  const competitiveThemes = buildCompetitiveThemes(ads);
  const byAdvertiser = advertisers.map((a) => {
    const subset = ads.filter((ad) => ad.advertiserId === a.id);
    const themeCounts = new Map<string, number>();
    for (const ad of subset) {
      for (const t of ad.themes) {
        themeCounts.set(t, (themeCounts.get(t) ?? 0) + 1);
      }
    }
    const topThemes = [...themeCounts.entries()]
      .sort((x, y) => y[1] - x[1])
      .slice(0, 5)
      .map(([t]) => t);

    return {
      advertiserId: a.id,
      name: a.name,
      role: (a.role === 'own' ? 'own' : 'competitor') as 'own' | 'competitor',
      metaAds: subset.filter((ad) => ad.platform === 'meta').length,
      googleAds: subset.filter((ad) => ad.platform === 'google').length,
      topThemes,
    };
  });

  return {
    meta: {
      siteId: opts.siteId,
      generatedAt: new Date().toISOString(),
      source: 'apify',
      schemaVersion: 1,
      advertisersScraped: scraped,
      advertisersFailed: failed,
      platforms,
    },
    ads,
    byAdvertiser,
    competitiveThemes,
    angles: deriveAdAngles(ads, competitiveThemes, maps.themes),
  };
}
