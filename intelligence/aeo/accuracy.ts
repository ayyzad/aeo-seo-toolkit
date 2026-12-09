/**
 * Brand-accuracy + own-domain citation scoring for AEO responses.
 * Heuristic only (no extra LLM cost). Good enough for panel trends.
 *
 * Scoring looks only at the sentence that mentions the brand and the ~500
 * characters after it. Counting positive words anywhere in the whole answer
 * would let a competitor's description make any mention of the brand
 * "accurate", and segment accuracy would sit at 100% with no variance.
 *
 * Positive signals are product truths specific to your brand (set them in the
 * site config's `aeoAccuracy.positiveSignals`); generic words are not signals.
 * With none configured, mentions score `unknown` rather than guessing.
 */

import type { AccuracyScore, BrandAxis, GapClass } from './types.js';

const DEFAULT_OWN_DOMAINS: string[] = [];

/** No built-in positive signals: they are specific to a brand's product. */
const POSITIVE_SIGNALS: string[] = [];

/** Mis-associations that indicate wrong frame or entity confusion. */
const NEGATIVE_SIGNALS = [
  'scam',
  'not a real',
  'shut down',
  'out of business',
  'discontinued',
  'defunct',
  'no longer',
  'recalled',
];

const WINDOW_AFTER = 500;

/**
 * Own-domain citation by hostname (exact or subdomain). `domains` carries
 * hostnames already resolved by the engine (Gemini grounding titles) for
 * redirect URLs whose hostname is not the source.
 */
export function citesOwnDomain(
  urls: string[],
  ownDomains: string[] = DEFAULT_OWN_DOMAINS,
  domains: string[] = [],
): boolean {
  const own = ownDomains.map((d) => d.toLowerCase().replace(/^www\./, ''));
  const matches = (host: string) => own.some((d) => host === d || host.endsWith(`.${d}`));
  for (const url of urls) {
    try {
      const host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
      if (matches(host)) return true;
    } catch {
      /* not a URL */
    }
  }
  return domains.some((d) => matches(d.toLowerCase().replace(/^www\./, '')));
}

/** The text window scored for accuracy: from the start of the mentioning sentence, 500 chars on. */
export function mentionWindow(text: string, brandName: string, mentionIndex?: number | null): string {
  const lower = text.toLowerCase();
  let idx = typeof mentionIndex === 'number' && mentionIndex >= 0 ? mentionIndex : lower.indexOf(brandName.toLowerCase());
  if (idx < 0) idx = lower.indexOf(brandName.toLowerCase().replace(/\s+/g, ''));
  if (idx < 0) return '';
  const before = lower.slice(0, idx);
  const sentenceStart = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '), before.lastIndexOf('\n'));
  const start = sentenceStart === -1 ? 0 : sentenceStart + 1;
  return lower.slice(start, idx + brandName.length + WINDOW_AFTER);
}

/**
 * Score how well the response describes the brand where it mentions it.
 * Any negative signal caps the score at `partial`; two make it `inaccurate`.
 */
export function scoreBrandAccuracy(
  text: string,
  brandName: string,
  mentionsBrand: boolean,
  opts: {
    mentionIndex?: number | null;
    signals?: { positiveSignals: string[]; negativeSignals: string[] };
  } = {},
): AccuracyScore {
  if (!mentionsBrand) return 'n/a';
  if (!text?.trim()) return 'unknown';

  const window = mentionWindow(text, brandName, opts.mentionIndex);
  if (!window) return 'unknown';

  let pos = 0;
  for (const s of opts.signals?.positiveSignals ?? POSITIVE_SIGNALS) if (window.includes(s)) pos++;
  let neg = 0;
  for (const s of opts.signals?.negativeSignals ?? NEGATIVE_SIGNALS) if (window.includes(s)) neg++;

  if (neg >= 2) return 'inaccurate';
  if (neg === 1) return pos >= 1 ? 'partial' : 'inaccurate';
  if (pos >= 3) return 'accurate';
  if (pos >= 1) return 'partial';
  return 'unknown';
}

export function accuracyIsGood(a: AccuracyScore): boolean {
  return a === 'accurate' || a === 'partial';
}

/**
 * Classify the outcome for action routing.
 */
export function classifyGap(opts: {
  brandAxis: BrandAxis;
  mentionsOwn: boolean;
  accuracy: AccuracyScore;
  citesOwn: boolean;
  competitorCount: number;
}): GapClass {
  const { brandAxis, mentionsOwn, accuracy, citesOwn, competitorCount } = opts;

  if (mentionsOwn) {
    if (accuracy === 'inaccurate') return 'wrong-frame';
    if (accuracyIsGood(accuracy) && citesOwn) return 'win';
    if (accuracyIsGood(accuracy) && !citesOwn) return 'cite-gap';
    return 'partial';
  }

  // Not mentioned
  if (brandAxis === 'branded') return 'entity';
  if (competitorCount >= 3) return 'competitor-owned';
  return 'list-miss';
}
