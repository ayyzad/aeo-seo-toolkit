/**
 * Ingest DataForSEO keyword-intel snapshot into the ontology graph.
 *
 * Creates ContentAssets for category-relevant competitor/own keywords and
 * links them to brands + themes so synthesize can form keyword-gap decisions.
 */

import { assetOntId, brandOntId, themeOntId } from '../ids.js';
import type { GraphBuilder } from '../graph.js';
import type { OntologyMaps } from '../maps.js';
import { matchThemes, resolveBrand } from '../maps.js';
import type { KeywordIntelSnapshot } from '../../shared/keyword-intel/types.js';
import { filterCategoryKeywords, isCategoryRelevantKeyword, loadKeywordFilter } from '../../shared/keyword-intel/filter.js';

export function ingestKeywordIntelSnapshot(
  g: GraphBuilder,
  siteId: string,
  snap: KeywordIntelSnapshot,
  maps: OntologyMaps,
): void {
  const filter = loadKeywordFilter(siteId);
  for (const domain of snap.domains) {
    const brand =
      resolveBrand(maps, domain.name) ||
      resolveBrand(maps, domain.domain) ||
      null;

    // Domain-level observation of organic scale
    if (domain.overview) {
      const obsId = `obs:dfs-overview:${domain.domain}`;
      g.ensure(obsId, 'Observation', `${domain.domain} organic overview`, {
        source: 'dataforseo',
        metrics: {
          organicEtv: domain.overview.organicEtv,
          organicCount: domain.overview.organicCount,
          pos1: domain.overview.organicPos1,
          pos2_3: domain.overview.organicPos2_3,
          pos4_10: domain.overview.organicPos4_10,
        },
        domain: domain.domain,
        role: domain.role,
      });
      if (brand) {
        g.link('aboutBrand', obsId, brandOntId(brand.slug));
      }
    }

    // Snapshots store what the filter accepted at pull time; re-apply the
    // current rules so a stale snapshot can't reintroduce junk the filter has
    // since learned to drop (a bare competitor name, a stray word fragment).
    const relevant = (
      domain.relevantKeywords?.length
        ? domain.relevantKeywords
        : filterCategoryKeywords(domain.keywords || [], { limit: 40, filter })
    ).filter((k) => k.keyword && isCategoryRelevantKeyword(k.keyword, filter));

    for (const kw of relevant) {
      if (!kw.keyword) continue;
      const id = assetOntId('keyword', `${domain.domain}:${kw.keyword}`);
      g.ensure(id, 'ContentAsset', kw.keyword, {
        assetKind: 'ranked_keyword',
        platform: 'google_organic',
        domain: domain.domain,
        role: domain.role,
        searchVolume: kw.searchVolume,
        cpc: kw.cpc,
        difficulty: kw.difficulty,
        intent: kw.intent,
        rankGroup: kw.rankGroup,
        etv: kw.etv,
        url: kw.url,
      });

      if (brand) {
        g.link(
          domain.role === 'own' ? 'ownedBy' : 'aboutBrand',
          id,
          brandOntId(brand.slug),
        );
      }

      for (const code of matchThemes(maps, kw.keyword)) {
        const tid = themeOntId(code);
        if (g.has(tid)) g.link('expressesTheme', id, tid);
      }
    }
  }
}
