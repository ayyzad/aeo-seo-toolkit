import { pageIdFromUrlOrPath } from '../seo/ids.js';
import type { AdPlatform, AdvertiserRole, CompetitorAd, AdsIntelAdvertiser } from './types.js';

function str(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (typeof v === 'number') return String(v);
  return undefined;
}

/**
 * Maps ad copy to theme codes. Codes come from the site's own theme map
 * (sites/<id>/ontology/maps/themes.json), never from this file: the scraper
 * builds one from the site's maps, tests pass their own.
 */
export type ThemeMatcher = (text: string) => string[];

const NO_THEMES: ThemeMatcher = () => [];

function linkedPages(url?: string, text?: string): string[] {
  const ids = new Set<string>();
  if (url) {
    const id = pageIdFromUrlOrPath(url, { blogOnly: true });
    if (id) ids.add(id);
  }
  if (text) {
    const urls = text.match(/https?:\/\/[^\s)\]>"']+/gi) || [];
    for (const u of urls) {
      const id = pageIdFromUrlOrPath(u, { blogOnly: true });
      if (id) ids.add(id);
    }
  }
  return [...ids];
}

export function normalizeMetaAd(
  raw: Record<string, unknown>,
  advertiser: AdsIntelAdvertiser,
  matchThemes: ThemeMatcher = NO_THEMES,
): CompetitorAd | null {
  // curious_coder/facebook-ads-library-scraper and similar shapes
  const snapshot = (raw.snapshot as Record<string, unknown>) || raw;
  const body =
    str(snapshot.body) ||
    str(raw.ad_creative_body) ||
    str(raw.body) ||
    str(raw.adText) ||
    str(raw.text) ||
    str((snapshot.cards as any)?.[0]?.body);
  const headline =
    str(snapshot.title) ||
    str(raw.ad_creative_link_title) ||
    str(raw.title) ||
    str(raw.headline) ||
    str((snapshot.cards as any)?.[0]?.title);
  const cta =
    str(snapshot.cta_text) ||
    str(raw.cta_text) ||
    str(raw.cta) ||
    str((raw.call_to_action as any)?.value?.link_title);
  const landingUrl =
    str(snapshot.link_url) ||
    str(raw.link_url) ||
    str(raw.linkUrl) ||
    str(raw.landingPage) ||
    str((snapshot.cards as any)?.[0]?.link_url);

  const id =
    str(raw.ad_archive_id) ||
    str(raw.adArchiveID) ||
    str(raw.id) ||
    str(raw.ad_id) ||
    `${advertiser.id}:meta:${(headline || body || '').slice(0, 40)}`;

  if (!headline && !body && !landingUrl) return null;

  const combined = [headline, body, cta].filter(Boolean).join(' ');
  const role: AdvertiserRole = advertiser.role === 'own' ? 'own' : 'competitor';

  return {
    id: `meta:${id}`,
    platform: 'meta',
    advertiserId: advertiser.id,
    advertiserName: advertiser.name,
    pageName:
      str(raw.page_name) || str(raw.pageName) || str(snapshot.page_name) || str(snapshot.pageName) || str(raw.advertiserName),
    role,
    headline,
    body,
    cta,
    landingUrl,
    linkedPageIds: linkedPages(landingUrl, combined),
    imageUrl:
      str(Array.isArray(snapshot.images) ? snapshot.images[0] : undefined) ||
      str(Array.isArray(raw.images) ? (raw.images as unknown[])[0] : undefined) ||
      str(raw.imageUrl),
    videoUrl:
      str(Array.isArray(snapshot.videos) ? snapshot.videos[0] : undefined) ||
      str(raw.videoUrl),
    startDate: str(raw.ad_delivery_start_time) || str(raw.startDate),
    endDate: str(raw.ad_delivery_stop_time) || str(raw.endDate),
    isActive: raw.is_active === true || raw.isActive === true || undefined,
    themes: matchThemes(combined),
  };
}

export function normalizeGoogleAd(
  raw: Record<string, unknown>,
  advertiser: AdsIntelAdvertiser,
  matchThemes: ThemeMatcher = NO_THEMES,
): CompetitorAd | null {
  // Google Ads Transparency scrapers vary; handle common fields
  const headline =
    str(raw.headline) ||
    str(raw.title) ||
    str((raw.headlines as any)?.[0]) ||
    str(raw.adTitle);
  const body =
    str(raw.description) ||
    str(raw.body) ||
    str((raw.descriptions as any)?.[0]) ||
    str(raw.adDescription);
  const landingUrl =
    str(raw.landingPage) ||
    str(raw.finalUrl) ||
    str(raw.url) ||
    str(raw.targetUrl) ||
    str((raw.urls as any)?.[0]);

  const id =
    str(raw.creativeId) ||
    str(raw.adId) ||
    str(raw.id) ||
    `${advertiser.id}:google:${(headline || body || landingUrl || '').slice(0, 40)}`;

  if (!headline && !body && !landingUrl) return null;

  const combined = [headline, body].filter(Boolean).join(' ');
  const role: AdvertiserRole = advertiser.role === 'own' ? 'own' : 'competitor';

  return {
    id: `google:${id}`,
    platform: 'google',
    advertiserId: advertiser.id,
    advertiserName: advertiser.name,
    pageName: str(raw.advertiserName) || str(raw.advertiser) || str(raw.advertiser_name) || str(raw.pageName),
    role,
    headline,
    body,
    landingUrl,
    linkedPageIds: linkedPages(landingUrl, combined),
    imageUrl: str(raw.imageUrl) || str((raw.images as any)?.[0]),
    videoUrl: str(raw.videoUrl),
    startDate: str(raw.firstShown) || str(raw.startDate),
    endDate: str(raw.lastShown) || str(raw.endDate),
    themes: matchThemes(combined),
  };
}

export function normalizeAd(
  platform: AdPlatform,
  raw: Record<string, unknown>,
  advertiser: AdsIntelAdvertiser,
  matchThemes: ThemeMatcher = NO_THEMES,
): CompetitorAd | null {
  return platform === 'meta'
    ? normalizeMetaAd(raw, advertiser, matchThemes)
    : normalizeGoogleAd(raw, advertiser, matchThemes);
}

const APP_STORE_HOSTS = ['play.google.com', 'apps.apple.com', 'itunes.apple.com'];

function wordRe(term: string): RegExp {
  const body = term
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[\\s-]+');
  return new RegExp(`(?<![a-z0-9])${body}(?![a-z0-9])`, 'i');
}

/**
 * Drop keyword-noise rows (e.g. a Meta keyword search for "Cuppa" matching unrelated shops).
 * If advertiser has no domains and no urlHints, keep all ads.
 *
 * Evidence, in order: the landing domain; an app-store landing whose path
 * names the brand; the platform-reported page/advertiser name; the full
 * advertiser name as a phrase in the copy. The config label stamped on the
 * ad is never evidence — matching it made every multi-word advertiser claim
 * every ad returned for its search.
 */
export function adBelongsToAdvertiser(
  ad: CompetitorAd,
  advertiser: AdsIntelAdvertiser,
): boolean {
  const domains = (advertiser.domains || []).map((d) => d.toLowerCase().replace(/^www\./, ''));
  const hints = (advertiser.urlHints || []).map((h) => h.toLowerCase());
  if (!domains.length && !hints.length) return true;

  const brandTokens = [
    advertiser.name,
    ...domains.map((d) => d.replace(/\.(com|app|io|co|net|org)$/i, '')),
    ...hints,
  ]
    .map((t) => t.toLowerCase())
    .filter((t) => t.length >= 4);
  const brandRes = brandTokens.map(wordRe);
  const hasBrandWord = (text: string) => brandRes.some((re) => re.test(text));

  const landing = (ad.landingUrl || '').toLowerCase();
  if (landing) {
    let host = '';
    try {
      host = new URL(ad.landingUrl!).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      host = '';
    }
    for (const d of domains) {
      if (host === d || host.endsWith(`.${d}`)) return true;
    }
    for (const h of hints) {
      if (landing.includes(h)) return true;
    }
    if (APP_STORE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
      // Store listings carry the app name in the path/query ("steamwell-espresso-app", "com.steamwell.shop").
      return hasBrandWord(landing.replace(/[/_.?=&-]+/g, ' ')) || hasBrandWord(ad.pageName || '');
    }
    // A landing page on a domain we don't know is someone else's ad.
    return false;
  }

  if (ad.pageName && hasBrandWord(ad.pageName)) return true;

  // No usable landing or page name — require the full advertiser name as a phrase in the copy.
  const copy = [ad.headline, ad.body, ad.cta].filter(Boolean).join(' ');
  const fullName = advertiser.name.trim();
  if (fullName.includes(' ') && wordRe(fullName).test(copy)) return true;
  return false;
}

export function buildCompetitiveThemes(
  ads: CompetitorAd[],
): Array<{ theme: string; count: number; examples: string[] }> {
  const map = new Map<string, { count: number; examples: string[] }>();
  for (const ad of ads.filter((a) => a.role === 'competitor')) {
    for (const theme of ad.themes) {
      const cur = map.get(theme) || { count: 0, examples: [] };
      cur.count++;
      const ex = ad.headline || ad.body || '';
      if (ex && cur.examples.length < 3 && !cur.examples.includes(ex.slice(0, 120))) {
        cur.examples.push(ex.slice(0, 120));
      }
      map.set(theme, cur);
    }
  }
  return [...map.entries()]
    .map(([theme, v]) => ({ theme, count: v.count, examples: v.examples }))
    .sort((a, b) => b.count - a.count);
}

/**
 * Suggested angles from what competitor ads do and do not say. Theme codes and
 * labels come from the site's theme map, so the same rule reads any category:
 * a theme many ads push is one to counter-position; a theme no ad touches is
 * open ground.
 */
export function deriveAdAngles(
  ads: CompetitorAd[],
  themes: Array<{ theme: string; count: number }>,
  mapThemes: Array<{ code: string; label: string }> = [],
): string[] {
  const angles: string[] = [];
  const counts = new Map(themes.map((t) => [t.theme, t.count]));
  const label = (code: string) => mapThemes.find((t) => t.code === code)?.label ?? code;
  const n = ads.filter((a) => a.role === 'competitor').length;

  for (const t of [...themes].sort((a, b) => b.count - a.count)) {
    if (t.count < 2) break;
    if (angles.length >= 3) break;
    angles.push(
      `Competitors push "${label(t.theme)}" in ${t.count} ads: counter-position it in titles, FAQs and AEO answers instead of echoing it.`,
    );
  }

  if (n >= 3) {
    const open = mapThemes.filter((t) => (counts.get(t.code) ?? 0) === 0).slice(0, 3);
    for (const t of open) {
      angles.push(
        `No competitor ad (of ${n}) expresses "${t.label}": open ground for organic content and AEO answers.`,
      );
    }
  }

  if (angles.length === 0) {
    angles.push('Collect more ads or enable more advertisers; messaging themes are still thin.');
  }
  return angles;
}
