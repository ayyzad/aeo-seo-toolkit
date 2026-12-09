import { assetOntId, brandOntId, themeOntId, pageOntId } from '../ids.js';
import type { GraphBuilder } from '../graph.js';
import type { OntologyMaps } from '../maps.js';
import { matchThemes, resolveBrand } from '../maps.js';
import type { AdsIntelSnapshot } from '../../shared/ads-intel/types.js';

/**
 * Competitor ads become ContentAssets (assetKind "ad"), linked to the advertiser's
 * Brand and to every Theme their copy expresses. The decision rules count those
 * theme links per kind of asset (decisions/rules/seo.ts, themeAssetCounts).
 */
export function ingestAdsSnapshot(
  g: GraphBuilder,
  siteId: string,
  snap: AdsIntelSnapshot,
  maps: OntologyMaps,
): void {
  for (const ad of snap.ads) {
    const id = assetOntId(ad.platform === 'meta' ? 'meta_ad' : 'google_ad', ad.id);
    g.ensure(id, 'ContentAsset', ad.headline || ad.body?.slice(0, 80) || ad.id, {
      assetKind: 'ad',
      platform: ad.platform === 'meta' ? 'meta_ads' : 'google_ads',
      advertiserName: ad.advertiserName,
      role: ad.role,
      headline: ad.headline,
      body: ad.body,
      cta: ad.cta,
      landingUrl: ad.landingUrl,
      themes: ad.themes,
    });

    const brand =
      resolveBrand(maps, ad.advertiserName) ||
      (ad.landingUrl ? resolveBrand(maps, ad.landingUrl) : null);

    if (brand) {
      g.link('ownedBy', id, brandOntId(brand.slug));
    }

    // Re-read the copy against the current theme map, so editing themes.json
    // takes effect without scraping again; keep the codes the snapshot stored.
    const text = [ad.headline, ad.body, ad.cta].filter(Boolean).join(' ');
    const codes = new Set([...matchThemes(maps, text), ...ad.themes]);
    for (const code of codes) {
      const tid = themeOntId(code);
      if (g.has(tid)) g.link('expressesTheme', id, tid);
    }

    for (const slug of ad.linkedPageIds) {
      const pid = pageOntId(siteId, slug);
      g.ensure(pid, 'Page', slug, { pageId: slug });
      g.link('landsOn', id, pid);
    }
  }
}
