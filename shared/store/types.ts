import type { ProductPageFinding } from './product.js';

/** One product in a shopping result (Google Shopping, an AI shopping answer). */
export interface ShoppingListing {
  title: string;
  rank: number;
  seller?: string | null;
  price?: string | null;
  url?: string | null;
  /** True when the store sells it (matched on seller name or the store's domain). */
  own: boolean;
}

export interface ShoppingResult {
  query: string;
  /** Where the results came from: 'google-shopping', 'chatgpt-shopping', ... */
  surface: string;
  ownRank: number | null;
  listings: ShoppingListing[];
}

/** sites/<id>/store-snapshots/<date>.json: what `npm run store-presence` saw. */
export interface StoreSnapshot {
  meta: { siteId: string; generatedAt: string; window: { id: string } };
  pages: ProductPageFinding[];
  /** Shopping results per query; null when they were not collected (no Firecrawl key, or --free). */
  shopping: ShoppingResult[] | null;
}
