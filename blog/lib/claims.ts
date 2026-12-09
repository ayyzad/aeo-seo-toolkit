/**
 * Pure helpers for the verify stage: which sentences are checkable claims,
 * and whether a page actually supports one.
 *
 * Two defects lived here. `compromise` returns the same array for money()
 * and numbers(), so every figure counted twice and a page containing just
 * that number (or the year) satisfied the "two entity hits" gate — a false
 * citation was inserted and the sentence skipped the fact-check. And its NER
 * returns no organisation for many small brands, so claims
 * about the brands this site writes about were never checked at all.
 */

import nlp from 'compromise';

export interface UncitedClaim {
  sentence: string;
  /** Named entities (organisations, people, places, known brands) */
  names: string[];
  /** Money and numbers, years excluded */
  quantities: string[];
  /** names + quantities, de-duplicated — for prompts and logs */
  entities: string[];
}

export interface MatchQuality {
  nameHits: number;
  quantityHits: number;
  /** Both a name and a quantity from the claim appear on the page. */
  supports: boolean;
}

const YEAR_RE = /^(19|20)\d{2}[.,]?$/;

function clean(s: string): string {
  return s.trim().replace(/[.,;:!?]+$/, '');
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Known brands mentioned in the sentence (word-boundary, case-insensitive). */
export function brandsIn(text: string, brands: string[]): string[] {
  const out: string[] = [];
  for (const b of brands) {
    const name = b.trim();
    if (!name) continue;
    if (new RegExp(`(?<![A-Za-z0-9])${escapeRe(name)}(?![A-Za-z0-9])`, 'i').test(text)) out.push(name);
  }
  return out;
}

/**
 * Sentences with a quantity AND a named entity that carry no hyperlink.
 * `knownBrands` augments NER with the site's own product/competitor names.
 */
export function findUncitedClaims(markdown: string, knownBrands: string[] = []): UncitedClaim[] {
  const claims: UncitedClaim[] = [];
  const doc = nlp(markdown);

  doc.sentences().forEach((sentence: any) => {
    const text: string = sentence.text().trim();
    if (text.length < 30 || text.length > 300) return;
    if (/\[.*?\]\(.*?\)/.test(text)) return;

    const money = (sentence.money().out('array') as string[]).map(clean);
    const numbers = (sentence.numbers().out('array') as string[]).map(clean);
    const quantities = [...new Set([...money, ...numbers])].filter((q) => q && !YEAR_RE.test(q));
    if (quantities.length === 0) return;

    const orgs = sentence.organizations().out('array') as string[];
    const people = sentence.people().out('array') as string[];
    const places = sentence.places().out('array') as string[];
    const names = [...new Set([...orgs, ...people, ...places, ...brandsIn(text, knownBrands)].map(clean).filter(Boolean))];
    if (names.length === 0) return;

    claims.push({ sentence: text, names, quantities, entities: [...names, ...quantities] });
  });

  return claims;
}

/**
 * Normalize number representations for fuzzy matching.
 * "30 million" → also check "30,000,000"; "34M" → "34,000,000".
 */
export function normalizeNumber(entity: string): string {
  const multipliers: Record<string, number> = {
    thousand: 1_000,
    k: 1_000,
    million: 1_000_000,
    m: 1_000_000,
    billion: 1_000_000_000,
    b: 1_000_000_000,
  };
  const match = entity.match(/^(\$?)(\d+(?:\.\d+)?)\s*(thousand|million|billion|k|m|b)$/i);
  if (!match) return entity;
  const [, prefix, numStr, suffix] = match;
  const num = parseFloat(numStr);
  const multiplier = multipliers[suffix.toLowerCase()];
  if (!multiplier) return entity;
  return `${prefix}${(num * multiplier).toLocaleString('en-US')}`;
}

function appears(entity: string, lowerText: string): boolean {
  const e = entity.toLowerCase();
  return lowerText.includes(e) || lowerText.includes(normalizeNumber(entity).toLowerCase());
}

/** Does `pageText` support the claim — at least one name AND one quantity from it? */
export function matchQuality(claim: Pick<UncitedClaim, 'names' | 'quantities'>, pageText: string): MatchQuality {
  const lower = pageText.toLowerCase();
  const nameHits = claim.names.filter((n) => appears(n, lower)).length;
  const quantityHits = claim.quantities.filter((q) => appears(q, lower)).length;
  return { nameHits, quantityHits, supports: nameHits >= 1 && quantityHits >= 1 };
}
