/**
 * Category relevance filter for DataForSEO ranked keywords.
 * Labs returns volume-sorted noise (unrelated retail, brand collisions). We keep the keywords
 * that belong to the site's category: its themes, its own brand and its competitors.
 *
 * What "relevant" means comes from the site, in this order:
 *   1. `sites/<id>/keyword-filter.json`: `{ include, exclude?, labsRegexStems }`.
 *   2. Otherwise a filter derived from `sites/<id>/ontology/maps` (theme patterns that are plain
 *      words, plus every brand name and alias).
 *   3. Otherwise no filter: every keyword that is not navigational is kept.
 *
 * Matching is on word boundaries: `grind` does not admit "grinder's remorse" and `steam` does not
 * admit "steamboat" unless you list them. A plural on the last word is allowed. Navigational and
 * support suffixes (login, careers, customer service, logo...) are dropped: they are a
 * competitor's own traffic, not demand we can serve.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RankedKeyword } from '../lib/dataforseo.js';
import { loadOntologyMaps } from '../../ontology/maps.js';
import { getSiteDir } from '../sites/registry.js';

export interface KeywordFilterConfig {
  include: string[];
  exclude?: string[];
  labsRegexStems: string[];
}

/** A theme pattern is usable as a plain term when it has no regex syntax. */
const PLAIN_TERM = /^[a-z0-9][a-z0-9 &'-]*$/i;

/**
 * The filter for a site: its keyword-filter.json, else one derived from its ontology maps
 * (plain-word theme patterns, brand names and aliases), else null (keep every non-navigational
 * keyword).
 */
export function loadKeywordFilter(siteId: string): KeywordFilterConfig | null {
  const path = resolve(getSiteDir(siteId), 'keyword-filter.json');
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf-8')) as KeywordFilterConfig;
  try {
    const maps = loadOntologyMaps(siteId);
    const terms = new Set<string>();
    for (const t of maps.themes) for (const p of t.patterns) if (PLAIN_TERM.test(p)) terms.add(p.toLowerCase());
    for (const b of maps.brands) for (const n of [b.name, ...(b.aliases ?? [])]) if (PLAIN_TERM.test(n)) terms.add(n.toLowerCase());
    if (terms.size === 0) return null;
    return { include: [...terms], labsRegexStems: [] };
  } catch {
    return null;
  }
}

/** A competitor's own support/corporate traffic — not demand our content can win. */
export const NAVIGATIONAL_SUFFIX: string[] = [
  'login',
  'log in',
  'sign in',
  'sign up',
  'customer service',
  'customer support',
  'phone number',
  'contact',
  'careers',
  'jobs',
  'logo',
  'png',
  'svg',
  'wiki',
  'wikipedia',
  'stock',
  'glassdoor',
  'linkedin',
  'reddit',
  'apk',
  'promo code',
  'referral code',
  'invite code',
  'coupon code',
  'net worth',
  'ceo',
  'headquarters',
];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Word-boundary pattern; a plural on the last word is allowed ("espresso machines"). */
function termPattern(term: string): RegExp {
  const words = term.toLowerCase().trim().split(/\s+/).map(escapeRe);
  words[words.length - 1] = `${words[words.length - 1]}s?`;
  return new RegExp(`(?<![a-z0-9])${words.join('[\\s-]+')}(?![a-z0-9])`, 'i');
}

const NAV_RE = NAVIGATIONAL_SUFFIX.map(termPattern);

export function isNavigationalKeyword(keyword: string): boolean {
  const k = keyword.toLowerCase().trim();
  return NAV_RE.some((re) => re.test(k));
}

export function isCategoryRelevantKeyword(keyword: string, filter?: KeywordFilterConfig | null): boolean {
  const k = keyword.toLowerCase().trim();
  if (!k) return false;
  if (isNavigationalKeyword(k)) return false;
  if (!filter?.include?.length) return true;
  if ((filter.exclude ?? []).some((t) => termPattern(t).test(k))) return false;
  return filter.include.some((t) => termPattern(t).test(k));
}

/**
 * A single RE2-style alternation for DataForSEO's request-side `regex`
 * filter, so a volume-sorted pull of a big domain returns category rows
 * instead of unrelated ones. Empty when the site has no filter (no server-side filtering).
 */
export function categoryRegexForLabs(filter?: KeywordFilterConfig | null): string {
  const stems = filter?.labsRegexStems?.length
    ? filter.labsRegexStems
    : (filter?.include ?? []).map((t) => escapeRe(t.toLowerCase().trim()).replace(/\s+/g, ' ?'));
  return stems.length ? `(${stems.join('|')})` : '';
}

/** Prefer better ranks and higher volume within the relevant set. */
export function relevanceScore(k: RankedKeyword): number {
  const vol = k.searchVolume ?? 0;
  const rank = k.rankGroup ?? 100;
  // Volume damped by rank position
  return (vol * (1 / (1 + Math.max(0, rank - 1) * 0.15))) / 1000;
}

export interface FilterKeywordsOptions {
  /** Max keywords to keep after filter (default 40) */
  limit?: number;
  /** Drop ranks worse than this (default 50) */
  maxRankGroup?: number;
  /** Min monthly volume (default 10) */
  minVolume?: number;
  /** Site-specific include/exclude (see loadKeywordFilter). Omit to keep every non-navigational keyword. */
  filter?: KeywordFilterConfig | null;
}

/**
 * Filter + re-rank Labs keywords for the site's category relevance.
 */
export function filterCategoryKeywords(
  keywords: RankedKeyword[],
  opts: FilterKeywordsOptions = {},
): RankedKeyword[] {
  const limit = opts.limit ?? 40;
  const maxRank = opts.maxRankGroup ?? 50;
  const minVol = opts.minVolume ?? 10;

  return keywords
    .filter((k) => {
      if (!k.keyword) return false;
      if (!isCategoryRelevantKeyword(k.keyword, opts.filter)) return false;
      const vol = k.searchVolume ?? 0;
      if (vol < minVol) return false;
      const rank = k.rankGroup ?? 999;
      if (rank > maxRank) return false;
      return true;
    })
    .sort((a, b) => relevanceScore(b) - relevanceScore(a))
    .slice(0, limit);
}
