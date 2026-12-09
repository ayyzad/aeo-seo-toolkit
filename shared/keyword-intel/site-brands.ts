import { loadOntologyMaps } from '../../ontology/maps.js';
import type { IntentBrand } from './intent.js';

/**
 * Own + competitor brands (with aliases) from sites/<site>/ontology/maps/brands.json,
 * in the shape classifyQueryIntent() wants. Empty when the maps are missing.
 */
export function siteIntentBrands(siteId: string): IntentBrand[] {
  try {
    const maps = loadOntologyMaps(siteId);
    return maps.brands.map((b) => ({
      name: b.name,
      role: b.role === 'own' ? 'own' : 'competitor',
      aliases: b.aliases ?? [],
    }));
  } catch {
    return [];
  }
}
