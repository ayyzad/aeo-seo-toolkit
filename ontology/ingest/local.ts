import { brandOntId, observationOntId, pageIdFromSlug, pageOntId } from '../ids.js';
import type { GraphBuilder } from '../graph.js';
import type { OntologyMaps } from '../maps.js';
import { resolveBrand } from '../maps.js';
import type { LocalSnapshot } from '../../shared/local/types.js';

export const pageIdOfUrl = (url: string) => pageIdFromSlug(url) || 'home';

/**
 * A local business's own pages and its map results. Each checked page becomes an Observation about that Page
 * (what it shows of the name, address and phone; what its LocalBusiness markup says). Each maps query becomes an
 * Observation about our Brand, with every rival in the results linked by `aboutBrand`. decisions/rules/local.ts reads them.
 */
export function ingestLocalSnapshot(g: GraphBuilder, siteId: string, snap: LocalSnapshot, maps: OntologyMaps): void {
  const win = snap.meta.window.id;
  for (const p of snap.pages) {
    const pid = pageOntId(siteId, pageIdOfUrl(p.url));
    g.ensure(pid, 'Page', p.url, { pageId: pageIdOfUrl(p.url), url: p.url });
    const oid = observationOntId('local', win, pid);
    g.ensure(oid, 'Observation', `NAP on ${p.url}`, { source: 'local', check: 'nap', expected: snap.expected, ...p });
    g.link('about', oid, pid);
  }
  const own = maps.brands.find((b) => b.role === 'own');
  for (const r of snap.mapPack ?? []) {
    const subject = own ? brandOntId(own.slug) : `site:${siteId}`;
    const oid = observationOntId('local-map', win, `${subject}:${r.query}`);
    g.ensure(oid, 'Observation', `Map results: ${r.query}`, { source: 'local', check: 'map-pack', ...r });
    if (own && g.has(subject)) g.link('about', oid, subject);
    for (const l of r.listings) {
      if (l.own) continue;
      const b = resolveBrand(maps, l.name) ?? (l.website ? resolveBrand(maps, l.website) : null);
      if (b && g.has(brandOntId(b.slug))) g.link('about', oid, brandOntId(b.slug), { rank: l.rank });
    }
  }
}
