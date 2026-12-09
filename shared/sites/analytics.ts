import type { SiteConfig } from './types.js';

/**
 * GSC property for this site. Empty string means not configured.
 */
export function gscSiteUrl(site: SiteConfig): string {
  return (site.analytics.gscSiteUrl || '').trim();
}

/**
 * CLI helper: print and exit when the site has no GSC property.
 * Intelligence commands that require Search Console call this once up front.
 */
export function requireGscSiteUrl(site: SiteConfig): string {
  const url = gscSiteUrl(site);
  if (!url) {
    console.error(`${site.id}: GSC site URL not configured (set analytics.gscSiteUrl in sites/${site.id}/site.config.ts)`);
    process.exit(1);
  }
  return url;
}

/** Bare numeric GA4 property id, or '' when unset. */
export function ga4PropertyId(site: SiteConfig): string {
  return (site.analytics.ga4PropertyId || '').replace(/^properties\//, '').trim();
}
