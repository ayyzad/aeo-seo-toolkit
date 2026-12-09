export type AdPlatform = 'meta' | 'google';

export type AdvertiserRole = 'own' | 'competitor';

export interface AdsIntelAdvertiser {
  id: string;
  name: string;
  /** Search string for Meta Ad Library */
  metaSearch?: string;
  /** Search string for Google Ads Transparency */
  googleSearch?: string;
  /**
   * Primary brand domains (e.g. steamwell.example). Used to filter out keyword-noise
   * ads that match the search string but land on unrelated sites.
   */
  domains?: string[];
  /**
   * Extra landing-URL substrings that count as this advertiser
   * (e.g. an app-store package id).
   */
  urlHints?: string[];
  enabled?: boolean;
  role?: AdvertiserRole;
}

export interface AdsIntelConfig {
  actors: {
    meta: string;
    google: string;
  };
  maxAdsPerAdvertiser: number;
  country: string;
  advertisers: AdsIntelAdvertiser[];
}

export interface CompetitorAd {
  id: string;
  platform: AdPlatform;
  advertiserId: string;
  /** Config label of the advertiser this ad was collected under (not evidence of who ran it). */
  advertiserName: string;
  /** The advertiser name the platform reported (Meta page name / Google advertiser), when present. */
  pageName?: string;
  role: AdvertiserRole;
  /** Primary ad copy / headline */
  headline?: string;
  body?: string;
  cta?: string;
  landingUrl?: string;
  /** Our own page ids, when the ad lands on (or links to) one of our blog pages */
  linkedPageIds: string[];
  imageUrl?: string;
  videoUrl?: string;
  startDate?: string;
  endDate?: string;
  isActive?: boolean;
  /** Theme codes from the site's ontology/maps/themes.json that the ad copy matches */
  themes: string[];
  raw?: Record<string, unknown>;
}

export interface AdsIntelSnapshot {
  meta: {
    siteId: string;
    generatedAt: string;
    source: 'apify';
    schemaVersion: 1;
    advertisersScraped: number;
    advertisersFailed: number;
    platforms: AdPlatform[];
  };
  ads: CompetitorAd[];
  byAdvertiser: Array<{
    advertiserId: string;
    name: string;
    role: AdvertiserRole;
    metaAds: number;
    googleAds: number;
    topThemes: string[];
  }>;
  /** Messaging themes across competitors (not us), as theme codes */
  competitiveThemes: Array<{ theme: string; count: number; examples: string[] }>;
  /** Suggested content/SEO angles from what ads do and do not say */
  angles: string[];
}
