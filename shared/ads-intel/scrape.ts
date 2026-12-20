import chalk from 'chalk';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { alexandriaOne, creditsFor, type AlexandriaCall } from '../lib/alexandria.js';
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
    advertisers: (raw.advertisers || []).map((a) => ({
      ...a,
      enabled: a.enabled !== false,
      role: a.role === 'own' ? 'own' : 'competitor',
    })),
  };
}

/** Bare hostname, as Adyntel wants it: no scheme, path or www. */
function companyDomain(advertiser: AdsIntelAdvertiser): string | undefined {
  const d = advertiser.domains?.[0]?.trim().toLowerCase();
  if (!d) return undefined;
  return d.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0] || undefined;
}

/**
 * Meta Ad Library page for one advertiser: Adyntel meta-ads/library/advertiser (5 Firecrawl credits when
 * ads come back), by company domain, else by Facebook page URL. Active ads in config.country.
 * Null when the advertiser has neither.
 */
export function buildMetaAdsInput(
  advertiser: AdsIntelAdvertiser,
  config: AdsIntelConfig,
): AlexandriaCall | null {
  const domain = companyDomain(advertiser);
  const fb = advertiser.facebookUrl?.trim();
  if (!domain && !fb) return null;
  return {
    provider: 'adyntel',
    capability: 'meta-ads/library/advertiser',
    options: { ...(domain ? { company_domain: domain } : { facebook_url: fb }), country_code: config.country },
  };
}

/**
 * Google Ads Transparency page for one advertiser: Adyntel google/ads by company domain, with the text
 * read from the creatives (extract_text: 10 Firecrawl credits when ads come back, else free). Adyntel
 * takes no region, so config.country does not apply here. Null without a domain.
 */
export function buildGoogleAdsInput(
  advertiser: AdsIntelAdvertiser,
  _config: AdsIntelConfig,
): AlexandriaCall | null {
  const domain = companyDomain(advertiser);
  if (!domain) return null;
  return { provider: 'adyntel', capability: 'google/ads', options: { company_domain: domain, extract_text: true } };
}

/** Credits for one ads call (creditsFor includes the google/ads extract_text add-on). */
export function adsCallCredits(call: AlexandriaCall): number {
  return creditsFor(call);
}

/** Every call a run makes (one page per advertiser and platform). */
export function planAdsCalls(config: AdsIntelConfig, advertisers: AdsIntelAdvertiser[], platforms: AdPlatform[]): AlexandriaCall[] {
  const calls: AlexandriaCall[] = [];
  for (const a of advertisers) {
    for (const p of platforms) {
      const call = p === 'meta' ? buildMetaAdsInput(a, config) : buildGoogleAdsInput(a, config);
      if (call) calls.push(call);
    }
  }
  return calls;
}

type Row = Record<string, any>;

const isoFromUnix = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? new Date(v * (v < 1e12 ? 1000 : 1)).toISOString() : typeof v === 'string' ? v : undefined;
const text = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : typeof (v as Row)?.text === 'string' ? (v as Row).text : undefined;
const firstUrl = (list: unknown, keys: string[]): string | undefined => {
  const x = Array.isArray(list) ? list[0] : undefined;
  if (typeof x === 'string') return x;
  for (const k of keys) if (typeof x?.[k] === 'string') return x[k];
  return undefined;
};

/** Adyntel Meta row (Meta Ad Library shape: snapshot.body may be { text }) → the row normalizeMetaAd reads. */
export function fromAdyntelMetaAd(r: Row): Row {
  const snap: Row = r?.snapshot ?? {};
  const cards = Array.isArray(snap.cards)
    ? snap.cards.map((c: Row) => ({ body: text(c?.body), title: c?.title, link_url: c?.link_url }))
    : undefined;
  return {
    ad_archive_id: r?.ad_archive_id,
    page_name: r?.page_name ?? snap.page_name,
    is_active: r?.is_active,
    publisher_platform: r?.publisher_platform,
    ad_delivery_start_time: isoFromUnix(r?.start_date ?? r?.start_date_string),
    ad_delivery_stop_time: isoFromUnix(r?.end_date ?? r?.end_date_string),
    snapshot: {
      body: text(snap.body),
      title: snap.title,
      cta_text: snap.cta_text,
      link_url: snap.link_url,
      cards,
      images: [firstUrl(snap.images, ['original_image_url', 'resized_image_url', 'url'])].filter(Boolean),
      videos: [firstUrl(snap.videos, ['video_hd_url', 'video_sd_url', 'url'])].filter(Boolean),
    },
  };
}

const looksLikeUrl = (s: string) => /^https?:\/\//i.test(s.trim());
const stripHtml = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Adyntel Google row → the row normalizeGoogleAd reads. The contract lists no landing URL (original_url is
 * the Transparency page, not the ad's destination) and no separate headline: the copy is the text Adyntel
 * reads from the creative (extract_text), used as the description. landingUrl stays empty.
 */
export function fromAdyntelGoogleAd(r: Row): Row {
  const variants: Row[] = Array.isArray(r?.variants) ? r.variants : [];
  const parts: string[] = [];
  for (const v of [r?.extracted_text, r?.text, ...variants.flatMap((x) => [x?.extracted_text, x?.text, x?.content])]) {
    if (typeof v === 'string' && v.trim() && !looksLikeUrl(v)) {
      const t = stripHtml(v);
      if (t && !parts.includes(t)) parts.push(t);
    }
  }
  const image = variants.map((v) => v?.content).find((c) => typeof c === 'string' && looksLikeUrl(c));
  return {
    creativeId: r?.creative_id,
    advertiserName: r?.advertiser_name,
    description: parts.join(' ') || undefined,
    imageUrl: image,
    firstShown: r?.start,
    lastShown: r?.last_seen,
    format: r?.format,
  };
}

export async function scrapeAdsIntel(opts: {
  siteId: string;
  platforms?: AdPlatform[];
  advertiserIds?: string[];
  verbose?: boolean;
  /** Bypass the 7-day intel cache */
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
      const call =
        platform === 'meta'
          ? buildMetaAdsInput(advertiser, config)
          : buildGoogleAdsInput(advertiser, config);
      if (!call) {
        if (opts.verbose) {
          const need = platform === 'meta' ? 'domains or facebookUrl' : 'domains';
          console.log(chalk.dim(`  ${platform} ads: ${advertiser.name} skipped (no ${need} in ads-intel.json)`));
        }
        continue;
      }

      if (opts.verbose) {
        console.log(chalk.dim(`  ${platform} ads: ${advertiser.name} (${call.provider}/${call.capability})…`));
      }

      try {
        const data = await alexandriaOne<Row>(call, { force: opts.force, verbose: opts.verbose });
        // One page per advertiser; an empty page (or HTTP 204) is free and has no list.
        const rows: Row[] = platform === 'meta' ? (Array.isArray(data?.results) ? data!.results : []) : Array.isArray(data?.ads) ? data!.ads : [];
        const items = rows
          .slice(0, config.maxAdsPerAdvertiser)
          .map((r) => (platform === 'meta' ? fromAdyntelMetaAd(r) : fromAdyntelGoogleAd(r)));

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
      source: 'firecrawl',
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
