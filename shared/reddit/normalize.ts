import type { RedditIntelConfig, RedditItem, RedditSignal, RedditSnapshot } from './types.js';

function num(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    // "1.2k" / "3M" as rendered by some scrapers
    const m = /^\s*([\d.,]+)\s*([kKmM])?\s*$/.exec(v);
    if (m) {
      const base = Number(m[1].replace(/,/g, ''));
      const mult = m[2] ? (m[2].toLowerCase() === 'k' ? 1e3 : 1e6) : 1;
      return Number.isFinite(base) ? Math.round(base * mult) : 0;
    }
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function str(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim()) return v.trim();
  return undefined;
}

function findHits(text: string, terms: string[]): string[] {
  const lower = text.toLowerCase();
  return terms.filter((t) => lower.includes(t.toLowerCase()));
}

/**
 * Normalize one Apify Reddit scraper row (trudax/* and similar shapes).
 */
export function normalizeRedditItem(
  raw: Record<string, unknown>,
  source: string,
  config: RedditIntelConfig,
): RedditItem | null {
  const title = str(raw.title);
  const body =
    str(raw.body) ||
    str(raw.selftext) ||
    str(raw.text) ||
    str(raw.parsedCommunityAndFlair) ||
    str(raw.commentBody) ||
    '';
  const combined = [title, body].filter(Boolean).join('\n');
  if (!combined.trim()) return null;

  const id =
    str(raw.id) ||
    str(raw.postId) ||
    str(raw.parsedId) ||
    str(raw.url) ||
    `${source}:${combined.slice(0, 40)}`;

  const url = str(raw.url) || str(raw.postUrl) || str(raw.communityUrl);
  const subreddit =
    str(raw.parsedCommunityName) ||
    str(raw.communityName) ||
    str(raw.subreddit) ||
    str(raw.community)?.replace(/^r\//, '');

  const isComment =
    raw.dataType === 'comment' ||
    raw.type === 'comment' ||
    (!!str(raw.parentId) && !title);

  const created =
    str(raw.createdAt) ||
    str(raw.created) ||
    (typeof raw.createdAt === 'number'
      ? new Date(raw.createdAt * (raw.createdAt < 1e12 ? 1000 : 1)).toISOString()
      : undefined);

  return {
    id: `reddit:${id}`,
    type: isComment ? 'comment' : title ? 'post' : 'unknown',
    title,
    body: combined.slice(0, 4000),
    url,
    subreddit,
    author: str(raw.username) || str(raw.author),
    score: num(
      raw.upVotes ?? raw.ups ?? raw.score ?? raw.votesCount ?? raw.upvotes ?? raw.numberOfUpvotes ?? raw.votes ?? raw.points,
    ),
    numComments: num(
      raw.numberOfComments ?? raw.numComments ?? raw.commentCount ?? raw.comments ?? raw.numberOfReplies ?? raw.replies,
    ),
    createdAt: created,
    brandHits: findHits(combined, config.brandTerms),
    competitorHits: findHits(combined, config.competitorTerms),
    source,
  };
}

/**
 * Keep items that mention a brand or competitor, or (when the site lists
 * `categoryMarkers` in reddit-intel.json) clear category language. Used to drop scraper
 * noise where a brand term matched as an ordinary word in unrelated threads. With no markers
 * configured, every item is kept.
 */
export function isRelevantRedditItem(item: RedditItem, categoryMarkers: string[] = []): boolean {
  if (item.brandHits.length > 0 || item.competitorHits.length > 0) return true;
  if (categoryMarkers.length === 0) return true;
  const lower = `${item.title || ''} ${item.body}`.toLowerCase();
  return categoryMarkers.some((m) => lower.includes(m.toLowerCase()));
}

const PAIN_MARKERS = [
  'not worth',
  'waste of money',
  'waste of time',
  'scam',
  'broke after',
  'stopped working',
  'too expensive',
  'terrible support',
  'alternative to',
  'switched from',
  'regret buying',
  'returned it',
];

/** Multi-word / intent-y phrases: bare "recommend" was matching unrelated threads. */
const OPPORTUNITY_MARKERS = [
  'looking for',
  'any recommendations',
  'recommend a',
  'better alternative',
  'alternative to',
  'better than',
  'what should i buy',
  'which one should',
  'switched from',
  'instead of',
  'thinking of dropping',
];

export function buildRedditSignals(items: RedditItem[]): RedditSignal[] {
  const signals: RedditSignal[] = [];

  for (const item of items) {
    if (item.brandHits.length) {
      signals.push({
        kind: 'brand-mention',
        summary: clip(`${item.title ? item.title + ' — ' : ''}${item.body}`),
        itemId: item.id,
        url: item.url,
        subreddit: item.subreddit,
        score: item.score + item.brandHits.length * 10,
        terms: item.brandHits,
      });
    }
    if (item.competitorHits.length) {
      signals.push({
        kind: 'competitor-mention',
        summary: clip(`${item.title ? item.title + ' — ' : ''}${item.body}`),
        itemId: item.id,
        url: item.url,
        subreddit: item.subreddit,
        score: item.score + item.competitorHits.length * 5,
        terms: item.competitorHits,
      });
    }
    // Pain / differentiation heuristics — require brand or competitor context
    const lower = `${item.title || ''} ${item.body}`.toLowerCase();
    const painHits = PAIN_MARKERS.filter((m) => lower.includes(m));
    const hasBrandContext =
      item.competitorHits.length > 0 ||
      item.brandHits.length > 0 ||
      item.source.startsWith('pain:');
    if (painHits.length && hasBrandContext) {
      signals.push({
        kind: 'pain-point',
        summary: clip(`${item.title ? item.title + ' — ' : ''}${item.body}`),
        itemId: item.id,
        url: item.url,
        subreddit: item.subreddit,
        score: item.score + painHits.length * 8,
        terms: [...item.competitorHits, ...painHits],
      });
    }
    const opportunityHits = OPPORTUNITY_MARKERS.filter((m) => lower.includes(m));
    if (opportunityHits.length && hasBrandContext) {
      signals.push({
        kind: 'opportunity-angle',
        summary: clip(`${item.title ? item.title + ' — ' : ''}${item.body}`),
        itemId: item.id,
        url: item.url,
        subreddit: item.subreddit,
        score: item.score + 3 + opportunityHits.length,
        terms: [...item.competitorHits, ...opportunityHits],
      });
    }
  }

  // Dedupe by itemId+kind
  const seen = new Set<string>();
  const deduped: RedditSignal[] = [];
  for (const s of signals.sort((a, b) => b.score - a.score)) {
    const k = `${s.kind}:${s.itemId}`;
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push(s);
  }
  return deduped;
}

export function buildRedditRollup(
  items: RedditItem[],
  signals: RedditSignal[],
): RedditSnapshot['rollup'] {
  const byCompetitor: Record<string, number> = {};
  const bySubreddit: Record<string, number> = {};

  for (const item of items) {
    for (const c of item.competitorHits) {
      byCompetitor[c] = (byCompetitor[c] ?? 0) + 1;
    }
    if (item.subreddit) {
      bySubreddit[item.subreddit] = (bySubreddit[item.subreddit] ?? 0) + 1;
    }
  }

  const painTexts = signals
    .filter((s) => s.kind === 'pain-point')
    .slice(0, 20)
    .map((s) => s.summary);

  return {
    brandMentions: signals.filter((s) => s.kind === 'brand-mention').length,
    competitorMentions: signals.filter((s) => s.kind === 'competitor-mention').length,
    byCompetitor,
    bySubreddit,
    topPainPhrases: painTexts,
  };
}

function clip(s: string, n = 220): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length <= n ? t : t.slice(0, n - 1) + '…';
}
