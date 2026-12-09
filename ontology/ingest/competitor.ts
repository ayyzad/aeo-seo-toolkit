import { assetOntId, brandOntId, themeOntId, urlAssetId } from '../ids.js';
import type { GraphBuilder } from '../graph.js';
import type { OntologyMaps } from '../maps.js';
import { matchThemes, resolveBrand } from '../maps.js';
import type { CompetitorContentSnapshot } from '../../shared/competitor-content/types.js';

export function ingestCompetitorContentSnapshot(
  g: GraphBuilder,
  _siteId: string,
  snap: CompetitorContentSnapshot,
  maps: OntologyMaps,
): void {
  for (const page of snap.pages) {
    const id = assetOntId('exa', urlAssetId(page.url));
    g.ensure(id, 'ContentAsset', page.title, {
      assetKind: 'web_page',
      platform: 'web',
      url: page.url,
      domain: page.domain,
      hasContent: page.hasContent,
      publishedDate: page.publishedDate,
      query: page.query,
      signals: page.signals,
    });

    const brand =
      (page.competitor && resolveBrand(maps, page.competitor)) ||
      resolveBrand(maps, page.domain) ||
      resolveBrand(maps, page.url);

    if (brand) {
      g.link('ownedBy', id, brandOntId(brand.slug));
    }

    const text = `${page.title} ${page.snippet || ''} ${page.markdown || ''}`;
    for (const code of matchThemes(maps, text)) {
      const tid = themeOntId(code);
      if (g.has(tid)) g.link('expressesTheme', id, tid);
    }
  }
}
