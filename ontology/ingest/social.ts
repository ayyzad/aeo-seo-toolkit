import { assetOntId, themeOntId, pageOntId, brandOntId } from '../ids.js';
import type { GraphBuilder } from '../graph.js';
import type { OntologyMaps } from '../maps.js';
import { matchThemes, resolveBrand } from '../maps.js';
import type { SocialSnapshot } from '../../shared/social/types.js';

/**
 * Organic posts become ContentAssets (assetKind "organic_post") with their engagement
 * metrics, linked to the account's Brand and to every Theme the caption or spoken
 * transcript expresses. The "creative angle" rule reads the best-engaged competitor posts per theme.
 */
export function ingestSocialSnapshot(
  g: GraphBuilder,
  siteId: string,
  snap: SocialSnapshot,
  maps: OntologyMaps,
): void {
  for (const post of snap.posts) {
    const id = assetOntId('social', post.id);
    g.ensure(id, 'ContentAsset', post.caption?.slice(0, 80) || post.id, {
      assetKind: 'organic_post',
      platform: post.platform,
      accountRole: post.role,
      username: post.username,
      url: post.url,
      metrics: post.metrics,
      publishedAt: post.publishedAt,
    });

    const brand =
      resolveBrand(maps, post.brand || '') ||
      resolveBrand(maps, post.username) ||
      (post.role === 'own' ? maps.brands.find((b) => b.role === 'own') : null);

    if (brand) {
      g.link(post.role === 'own' ? 'ownedBy' : 'aboutBrand', id, brandOntId(brand.slug));
    }

    // Include spoken transcript when present — video meaning is not only the caption
    const text = `${post.caption || ''} ${post.transcript || ''} ${post.username}`;
    for (const code of matchThemes(maps, text)) {
      const tid = themeOntId(code);
      if (g.has(tid)) g.link('expressesTheme', id, tid);
    }

    for (const slug of post.linkedPageIds) {
      const pid = pageOntId(siteId, slug);
      g.ensure(pid, 'Page', slug, { pageId: slug });
      g.link('landsOn', id, pid);
    }
  }
}
