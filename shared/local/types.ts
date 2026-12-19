import type { NapExpected, NapPageFinding } from './nap.js';

/** One business in a map result (the local pack or a maps search). */
export interface MapListing {
  name: string;
  rank: number;
  rating?: number | null;
  reviews?: number | null;
  /** True when it is this business (matched on name, phone or website). */
  own: boolean;
  website?: string | null;
  phone?: string | null;
}

export interface MapPackResult {
  query: string;
  /** Our position, or null when the business is not in the results. */
  ownRank: number | null;
  listings: MapListing[];
}

/** sites/<id>/local-snapshots/<date>.json: what `npm run local-presence` saw. */
export interface LocalSnapshot {
  meta: { siteId: string; generatedAt: string; window: { id: string } };
  expected: NapExpected;
  pages: NapPageFinding[];
  /** Map results per maps query; null when they were not collected (no Firecrawl key, or --free). */
  mapPack: MapPackResult[] | null;
}
