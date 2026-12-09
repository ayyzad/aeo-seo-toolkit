/**
 * AEO prompt panel taxonomy + scoring types.
 * See sites/<site>/research/aeo-prompt-playbook.md
 */

/** How the brand appears in the prompt text. */
export type BrandAxis = 'branded' | 'unbranded' | 'competitor-seeded';

/** Buyer intent. */
export type PromptIntent =
  | 'informational'
  | 'commercial'
  | 'transactional'
  | 'navigational';

/**
 * How the prompt is phrased. `category`: the category's own product words
 * ("best espresso machines"). `buyer`: the problem in the buyer's words, product
 * words left out ("my espresso tastes bitter"). Brands that win the first often
 * vanish in the second — report both, never blended.
 */
export type PromptWords = 'category' | 'buyer';

/** Journey stage. */
export type PromptJourney = 'learn' | 'compare' | 'choose';

/**
 * Claim / differentiator row for the claim matrix: what the prompt tests the
 * answer engine on. Free-form, but prefer this shared set so rows compare
 * across prompts and over time:
 *  - product-identity: does the engine know what the brand is and sells?
 *  - competitive-compare: head-to-head against a named competitor
 *  - pricing: price, cost, value-for-money questions
 *  - availability: where and how to buy, regions, stock, shipping
 *  - feature-match: a specific capability or spec the buyer needs
 *  - how-to: usage, setup or maintenance questions
 *  - category-leader: "best X" lists where the brand should appear
 *  - alternatives: "alternatives to <competitor>" questions
 *  - buying-criteria: how to choose between options in the category
 */
export type ClaimCode =
  | 'product-identity'
  | 'competitive-compare'
  | 'pricing'
  | 'availability'
  | 'feature-match'
  | 'how-to'
  | 'category-leader'
  | 'alternatives'
  | 'buying-criteria'
  | (string & {});

export type AccuracyScore =
  | 'accurate'
  | 'partial'
  | 'inaccurate'
  | 'unknown'
  | 'n/a';

/**
 * Why we missed (or won) — drives action class, not auto-blog.
 */
export type GapClass =
  | 'win'
  | 'partial'
  | 'entity'
  | 'list-miss'
  | 'wrong-frame'
  | 'cite-gap'
  | 'competitor-owned';

/** One row in the fixed AEO prompt panel. */
export interface AeoPrompt {
  id: string;
  question: string;
  clusterId: string;
  brandAxis: BrandAxis;
  intent: PromptIntent;
  journey: PromptJourney;
  claim: ClaimCode;
  /** Why this prompt exists (intel tags). */
  intelSources?: string[];
  /** Phrasing axis; untagged prompts are left out of the words split. */
  words?: PromptWords;
}

/** v2 file shape for aeo-curated-queries.json */
export interface AeoPromptPanel {
  version: 2;
  panelId: string;
  frozenAt: string;
  notes?: string;
  prompts: AeoPrompt[];
}

/** Legacy v1: clusterId → question strings */
export type AeoPromptPanelLegacy = Record<string, string[]>;

export interface SegmentRate {
  n: number;
  mentionRate: number;
  /** Among prompts where the brand was mentioned (or n/a if none). */
  accuracyRate?: number;
  citationRate?: number;
  /** Prompts where a chat engine recommended us (not just named us). Absent when nothing was classified. */
  recommendedRate?: number;
}

export interface AeoSegmentMetrics {
  branded: SegmentRate;
  unbranded: SegmentRate;
  competitorSeeded: SegmentRate;
  byClaim: Record<string, SegmentRate>;
  /** Category words vs buyer words — only prompts tagged with `words`. */
  byWords?: Record<PromptWords, SegmentRate>;
  /** Own domain cited on any engine for the prompt. */
  ownDomainCitationRate: number;
  gapClassCounts: Record<GapClass, number>;
}
