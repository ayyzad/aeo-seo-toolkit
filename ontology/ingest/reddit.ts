import { assetOntId, brandOntId, themeOntId } from '../ids.js';
import type { GraphBuilder } from '../graph.js';
import type { OntologyMaps } from '../maps.js';
import { matchThemes, resolveBrand } from '../maps.js';
import type { RedditSnapshot } from '../../shared/reddit/types.js';

export function ingestRedditSnapshot(
  g: GraphBuilder,
  _siteId: string,
  snap: RedditSnapshot,
  maps: OntologyMaps,
): void {
  for (const item of snap.items) {
    const id = assetOntId('reddit', item.id);
    g.ensure(id, 'ContentAsset', item.title || item.body.slice(0, 80), {
      assetKind: 'reddit_item',
      platform: 'reddit',
      subreddit: item.subreddit,
      score: item.score,
      url: item.url,
      itemType: item.type,
    });

    const text = `${item.title || ''} ${item.body}`;
    for (const hit of [...item.brandHits, ...item.competitorHits]) {
      const brand = resolveBrand(maps, hit);
      if (brand) {
        g.link('aboutBrand', id, brandOntId(brand.slug), { mention: hit });
      }
    }

    for (const code of matchThemes(maps, text)) {
      const tid = themeOntId(code);
      if (g.has(tid)) g.link('expressesTheme', id, tid);
    }
  }
}
