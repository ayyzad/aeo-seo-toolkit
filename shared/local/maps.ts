/**
 * Map results for a local business, through Firecrawl's library (firecrawl-maps businesses/search, 10 credits a
 * query, up to 20 places). Pure: builds the calls and reads the results; the command sends them.
 */
import type { AlexandriaCall } from '../lib/alexandria.js';
import type { LocalConfig } from '../sites/types.js';
import { samePhone, type NapExpected } from './nap.js';
import type { MapListing, MapPackResult } from './types.js';

/** Places to keep per query: the pack shows three, the list below it matters to about ten. */
const KEEP = 10;

export function mapPackCalls(local: LocalConfig, country = local.country): AlexandriaCall[] {
  return (local.mapsQueries ?? []).map((query) => ({
    provider: 'firecrawl-maps',
    capability: 'businesses/search',
    options: { query, limit: KEEP, include_opening_hours: false, ...(country ? { country: country.toLowerCase() } : {}) },
  }));
}

const hostOf = (u: string | null | undefined) => {
  if (!u) return '';
  try {
    return new URL(/^https?:\/\//.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
};
const normName = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** This business, matched on its phone, its website's host, or its exact name. */
export function isOwnPlace(p: { name?: string | null; phone?: string | null; phone_e164?: string | null; website?: string | null }, want: NapExpected, domain: string): boolean {
  const phone = p.phone_e164 ?? p.phone;
  if (phone && samePhone(phone, want.phone)) return true;
  const h = hostOf(p.website);
  if (h && (h === domain.replace(/^www\./, '') || h.endsWith(`.${domain.replace(/^www\./, '')}`))) return true;
  return Boolean(p.name) && normName(p.name!) === normName(want.name);
}

/** One query's places, in the order Maps ranked them. `data` is the call's result (a page with `results`). */
export function parseMapPack(query: string, data: unknown, want: NapExpected, domain: string): MapPackResult {
  const d = data as { results?: unknown[] } | unknown[] | null;
  const places = (Array.isArray(d) ? d : d?.results ?? []) as Array<Record<string, any>>;
  const listings: MapListing[] = places
    .filter((p) => p.business_status !== 'permanently_closed')
    .slice(0, KEEP)
    .map((p, i) => ({
      name: String(p.name ?? ''),
      rank: i + 1,
      rating: typeof p.rating === 'number' ? p.rating : null,
      reviews: typeof p.review_count === 'number' ? p.review_count : null,
      own: isOwnPlace(p, want, domain),
      website: p.website ?? null,
      phone: p.phone ?? null,
    }));
  return { query, ownRank: listings.find((l) => l.own)?.rank ?? null, listings };
}
