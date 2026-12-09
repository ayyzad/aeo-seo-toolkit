/**
 * Classify GSC search queries by shape: short keywords vs questions vs longer
 * natural-language sentences. Heuristic only — GSC does not expose this natively.
 */

import type { QueryShape } from '../shared/seo/types.js';
import { queryIdFromText } from '../shared/seo/ids.js';

export type { QueryShape };

export interface QueryShapeInput {
  query: string;
  impressions: number;
  clicks: number;
  position: number;
}

export interface QueryShapeBucket {
  shape: QueryShape;
  queries: number;
  impressions: number;
  clicks: number;
  /** Impression-weighted average position */
  avgPosition: number;
  top: QueryShapeInput[];
}

export interface QueryShapeReport {
  total: {
    queries: number;
    impressions: number;
    clicks: number;
  };
  buckets: Record<QueryShape, QueryShapeBucket>;
}

const QUESTION_STARTERS = new Set([
  'who',
  'what',
  'where',
  'when',
  'why',
  'how',
  'which',
  'whose',
  'whom',
  'is',
  'are',
  'was',
  'were',
  'do',
  'does',
  'did',
  'can',
  'could',
  'should',
  'would',
  'will',
  'may',
  'might',
  'shall',
  "what's",
  "who's",
  "where's",
  "when's",
  "why's",
  "how's",
  "isn't",
  "aren't",
  "don't",
  "doesn't",
  "didn't",
  "can't",
  "couldn't",
  "shouldn't",
  "wouldn't",
  "won't",
]);

/** Minimum tokens for non-question long natural language. */
export const LONG_NL_MIN_TOKENS = 6;
/** Character length fallback for long NL (handles low-whitespace queries). */
export const LONG_NL_MIN_CHARS = 40;

/**
 * Normalize a query for classification (lowercase, collapse whitespace).
 */
export function normalizeQuery(query: string): string {
  return queryIdFromText(query);
}

/**
 * Classify a single search query string.
 *
 * Priority:
 * 1. question — ends with `?` or starts with a question word
 * 2. long-nl — long enough to look like a sentence/phrase, not a keyword
 * 3. keyword — short, classic SEO head terms
 */
export function classifyQueryShape(query: string): QueryShape {
  const q = normalizeQuery(query);
  if (!q) return 'keyword';

  const tokens = q.split(' ').filter(Boolean);
  const first = tokens[0]?.replace(/[^a-z'']/g, '') ?? '';

  if (q.includes('?') || QUESTION_STARTERS.has(first)) {
    return 'question';
  }

  if (tokens.length >= LONG_NL_MIN_TOKENS || q.length >= LONG_NL_MIN_CHARS) {
    return 'long-nl';
  }

  return 'keyword';
}

function emptyBucket(shape: QueryShape): QueryShapeBucket {
  return {
    shape,
    queries: 0,
    impressions: 0,
    clicks: 0,
    avgPosition: 0,
    top: [],
  };
}

/**
 * Aggregate query rows into shape buckets with impression-weighted position
 * and top queries per shape (by impressions).
 */
export function buildQueryShapeReport(
  rows: QueryShapeInput[],
  topN = 8,
): QueryShapeReport {
  const buckets: Record<QueryShape, QueryShapeBucket> = {
    keyword: emptyBucket('keyword'),
    question: emptyBucket('question'),
    'long-nl': emptyBucket('long-nl'),
  };

  // positionSum weighted by impressions for avg
  const posWeight: Record<QueryShape, { sum: number; weight: number }> = {
    keyword: { sum: 0, weight: 0 },
    question: { sum: 0, weight: 0 },
    'long-nl': { sum: 0, weight: 0 },
  };

  const byShape: Record<QueryShape, QueryShapeInput[]> = {
    keyword: [],
    question: [],
    'long-nl': [],
  };

  let totalImp = 0;
  let totalClicks = 0;

  for (const row of rows) {
    const shape = classifyQueryShape(row.query);
    const b = buckets[shape];
    b.queries += 1;
    b.impressions += row.impressions;
    b.clicks += row.clicks;
    totalImp += row.impressions;
    totalClicks += row.clicks;

    if (row.impressions > 0 && row.position > 0) {
      posWeight[shape].sum += row.position * row.impressions;
      posWeight[shape].weight += row.impressions;
    }

    byShape[shape].push(row);
  }

  for (const shape of Object.keys(buckets) as QueryShape[]) {
    const w = posWeight[shape];
    buckets[shape].avgPosition = w.weight > 0 ? w.sum / w.weight : 0;
    buckets[shape].top = [...byShape[shape]]
      .sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks)
      .slice(0, topN);
  }

  return {
    total: {
      queries: rows.length,
      impressions: totalImp,
      clicks: totalClicks,
    },
    buckets,
  };
}

export const QUERY_SHAPE_LABELS: Record<QueryShape, string> = {
  keyword: 'Keyword',
  question: 'Question',
  'long-nl': 'Long NL',
};

export const QUERY_SHAPE_ORDER: QueryShape[] = ['keyword', 'question', 'long-nl'];
