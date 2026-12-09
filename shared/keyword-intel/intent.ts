/**
 * Query intent classification — rule-based, no LLM.
 *
 * Used for DataForSEO keyword gaps today and designed for GSC queries next:
 * a query that is a competitor's own name ("steamwell", "steamwell login") is
 * navigational and unwinnable; "alternatives to steamwell" is a comparison we can win.
 */

export type QueryIntent = 'branded' | 'navigational' | 'comparison' | 'informational' | 'transactional' | 'generic';

export interface IntentBrand {
  name: string;
  role: 'own' | 'competitor';
  aliases: string[];
}

export interface QueryIntentResult {
  intent: QueryIntent;
  /** Brand the query is about, when one is named */
  brand?: string;
  brandRole?: 'own' | 'competitor';
  /** True when the query cannot reasonably be won by our content (someone else's navigational query). */
  unwinnable: boolean;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const COMPARISON = /\b(alternatives?|vs\.?|versus|like|similar|better than|compared?|comparison|instead of|competitors?|replacement|or)\b/i;
const QUESTION = /^(what|which|who|how|why|when|where|is|are|can|do|does|should|will)\b|\?$/i;
const TRANSACTIONAL = /\b(download|install|sign ?up|apk|get the app|referral code|promo code|invite code)\b/i;
/** Phrases that still mean "I want this specific brand's thing", not a comparison. */
const NAV_PHRASES = [
  'application', 'apps', 'app', 'login', 'log in', 'sign in', 'sign up', 'account', 'customer service', 'support',
  'phone number', 'contact', 'careers', 'jobs', 'reviews', 'review', 'legit', 'reddit', 'wiki', 'stock', 'logo',
  'website', 'extension', 'code', 'promo',
  'referral', 'apk', 'download', 'scam', 'safe', 'worth it', 'net worth', 'ceo', 'headquarters', 'address', 'hours',
  'coupons', 'coupon', 'deals', 'deal', 'offers', 'offer', 'program', 'bonus',
  'the', 'for', 'of', 'my', 'on', 'in', 'and',
];
const NAV_PHRASE_RES = NAV_PHRASES.sort((a, b) => b.length - a.length).map((p) => new RegExp(`(?<![a-z0-9])${escapeRe(p)}(?![a-z0-9])`, 'gi'));

/** True when nothing but navigational filler remains once the brand is removed. */
function onlyNavFiller(rest: string): boolean {
  let r = rest;
  for (const re of NAV_PHRASE_RES) r = r.replace(re, ' ');
  return r.replace(/[^a-z0-9]+/gi, '').length === 0;
}

function findBrand(query: string, brands: IntentBrand[]): { brand: IntentBrand; alias: string } | null {
  let best: { brand: IntentBrand; alias: string } | null = null;
  for (const b of brands) {
    for (const alias of [...b.aliases, b.name]) {
      const re = new RegExp(`(?<![a-z0-9])${escapeRe(alias.toLowerCase())}(?![a-z0-9])`, 'i');
      if (re.test(query) && (!best || alias.length > best.alias.length)) best = { brand: b, alias };
    }
  }
  return best;
}

export function classifyQueryIntent(query: string, brands: IntentBrand[] = []): QueryIntentResult {
  const q = query.toLowerCase().replace(/\s+/g, ' ').trim();
  const hit = findBrand(q, brands);

  if (hit) {
    const rest = q
      .replace(new RegExp(`(?<![a-z0-9])${escapeRe(hit.alias.toLowerCase())}(?![a-z0-9])`, 'i'), ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const base = { brand: hit.brand.name, brandRole: hit.brand.role };
    if (hit.brand.role === 'own') {
      return { intent: 'branded', ...base, unwinnable: false };
    }
    if (COMPARISON.test(q)) return { intent: 'comparison', ...base, unwinnable: false };
    if (QUESTION.test(q)) return { intent: 'informational', ...base, unwinnable: false };
    if (rest === '' || onlyNavFiller(rest)) {
      return { intent: 'navigational', ...base, unwinnable: true };
    }
    if (TRANSACTIONAL.test(q)) return { intent: 'transactional', ...base, unwinnable: true };
    // "steamwell descaling tips" — brand-adjacent informational
    return { intent: 'informational', ...base, unwinnable: false };
  }

  if (COMPARISON.test(q)) return { intent: 'comparison', unwinnable: false };
  if (QUESTION.test(q)) return { intent: 'informational', unwinnable: false };
  if (TRANSACTIONAL.test(q)) return { intent: 'transactional', unwinnable: false };
  return { intent: 'generic', unwinnable: false };
}
