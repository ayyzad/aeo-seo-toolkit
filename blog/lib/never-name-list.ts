import { loadCanonical } from '../../ontology/canonical.js';
import type { SiteConfig } from '../../shared/sites/types.js';
import type { NeverName } from './never-name.js';

/**
 * Every company a site's blog does not name: its own list (SiteConfig.neverName, matched ignoring
 * case) plus each competitor in its brand registry (sites/<site>/ontology/maps/brands.json, matched
 * as written, with its sites), less the names the site may print (SiteConfig.mayName). The registry
 * grows with every AEO run (tools/aeo-proof/brand-index.mjs), so a vendor the answers recommend is
 * covered without editing the config. A site with no list of its own names freely: the registry
 * only extends a list the site owner set.
 */
const cache = new Map<string, NeverName[]>();

export function neverNameOf(site: Pick<SiteConfig, 'id' | 'neverName' | 'mayName'>): NeverName[] {
  const own = site.neverName ?? [];
  if (own.length === 0) return [];
  // Read once per process and site: the verify stage asks for every source it checks.
  const key = `${site.id}|${own.join(',')}|${(site.mayName ?? []).join(',')}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const skip = new Set([...own, ...(site.mayName ?? [])].map((n) => n.toLowerCase()));
  let rivals: NeverName[] = [];
  try {
    rivals = loadCanonical(site.id)
      .brands.filter((b) => b.role === 'competitor' && !skip.has(b.name.toLowerCase()) && !b.aliases.some((a) => (site.mayName ?? []).some((m) => m.toLowerCase() === a.toLowerCase())))
      .map((b) => ({ name: b.name, exact: true as const, domains: (b.domains ?? []).filter((d) => !d.includes('/')) }));
  } catch {
    // A site without a brand registry keeps its own list.
  }
  const list = [...own, ...rivals];
  cache.set(key, list);
  return list;
}
