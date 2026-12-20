/**
 * Shopping results for an online store, through Firecrawl's library: the product cards on a Google results page
 * (cloro search/google, `shoppingCards`, 5 credits a query). Pure: builds the calls and reads the results.
 * The card fields are not in the published contract, so the reader accepts the usual names for each.
 */
import type { AlexandriaCall } from '../lib/alexandria.js';
import type { ShoppingListing, ShoppingResult } from './types.js';

export function shoppingCalls(queries: string[], country = 'US'): AlexandriaCall[] {
  return queries.map((query) => ({ provider: 'cloro', capability: 'search/google', options: { query, gl: country.toUpperCase(), hl: 'en' } }));
}

const str = (...vs: unknown[]) => {
  for (const v of vs) if (typeof v === 'string' && v.trim()) return v.trim();
  return null;
};
const hostOf = (u: string | null | undefined) => {
  if (!u) return '';
  try {
    return new URL(u).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
};

/** Ours when the seller is one of our names, or the card links to our domain. */
export function isOwnListing(l: { seller?: string | null; url?: string | null }, ownNames: string[], domain: string): boolean {
  const d = domain.replace(/^www\./, '').toLowerCase();
  const h = hostOf(l.url);
  if (h && (h === d || h.endsWith(`.${d}`))) return true;
  const s = l.seller?.toLowerCase().trim();
  return Boolean(s) && ownNames.some((n) => n.toLowerCase() === s || s === d);
}

export function parseShopping(query: string, data: unknown, ownNames: string[], domain: string, surface = 'google-shopping'): ShoppingResult {
  const r = (data as { result?: unknown })?.result ?? data;
  const cards = ((r as Record<string, unknown>)?.shoppingCards ?? []) as Array<Record<string, any>>;
  const listings: ShoppingListing[] = cards.map((c, i) => {
    const url = str(c.link, c.url, c.productLink, c.product_link);
    const seller = str(c.seller, c.merchant, c.source, c.store, c.merchantName, c.merchant?.name);
    return {
      title: str(c.title, c.name) ?? '',
      rank: typeof c.position === 'number' ? c.position : i + 1,
      seller,
      price: str(c.price, c.extractedPrice != null ? String(c.extractedPrice) : null),
      url,
      own: false,
    };
  });
  for (const l of listings) l.own = isOwnListing(l, ownNames, domain);
  return { query, surface, ownRank: listings.find((l) => l.own)?.rank ?? null, listings };
}
