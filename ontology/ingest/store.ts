import { brandOntId, observationOntId, pageOntId } from '../ids.js';
import type { GraphBuilder } from '../graph.js';
import type { OntologyMaps } from '../maps.js';
import { resolveBrand } from '../maps.js';
import type { StoreSnapshot } from '../../shared/store/types.js';
import { pageIdOfUrl } from './local.js';

/**
 * An online store's product pages and its shopping results. Each product page becomes an Observation about that
 * Page (its schema.org Product data and what is missing); each shopping query an Observation about our Brand, with
 * rival sellers linked. decisions/rules/store.ts reads them.
 */
export function ingestStoreSnapshot(g: GraphBuilder, siteId: string, snap: StoreSnapshot, maps: OntologyMaps): void {
  const win = snap.meta.window.id;
  for (const p of snap.pages) {
    const pid = pageOntId(siteId, pageIdOfUrl(p.url));
    g.ensure(pid, 'Page', p.name ?? p.url, { pageId: pageIdOfUrl(p.url), url: p.url });
    const oid = observationOntId('store', win, pid);
    g.ensure(oid, 'Observation', `Product data on ${p.url}`, { source: 'store', check: 'product-markup', ...p });
    g.link('about', oid, pid);
  }
  const own = maps.brands.find((b) => b.role === 'own');
  for (const r of snap.shopping ?? []) {
    const subject = own ? brandOntId(own.slug) : `site:${siteId}`;
    const oid = observationOntId('store-shopping', win, `${subject}:${r.surface}:${r.query}`);
    g.ensure(oid, 'Observation', `Shopping results (${r.surface}): ${r.query}`, { source: 'store', check: 'shopping', ...r });
    if (own && g.has(subject)) g.link('about', oid, subject);
    for (const l of r.listings) {
      if (l.own || !l.seller) continue;
      const b = resolveBrand(maps, l.seller) ?? (l.url ? resolveBrand(maps, l.url) : null);
      if (b && g.has(brandOntId(b.slug))) g.link('about', oid, brandOntId(b.slug), { rank: l.rank });
    }
  }
}
