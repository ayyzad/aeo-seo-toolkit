/**
 * Build a ranked list of Reddit URLs worth a human follow-up
 * (comment / reply). Uses latest snapshot — no network.
 */

import type { RedditItem, RedditSignal, RedditSnapshot } from './types.js';

export interface RedditOutreachTarget {
  /** Thread or comment URL to open */
  url: string;
  /** Prefer post threads for entry; comment = reply-target */
  entryType: 'post' | 'comment' | 'unknown';
  subreddit?: string;
  title: string;
  snippet: string;
  kind: 'brand-mention' | 'competitor-mention' | 'pain-point' | 'opportunity-angle' | 'mixed';
  score: number;
  competitorHits: string[];
  brandHits: string[];
  /** Why this made the list */
  why: string;
}

const BOT_AUTHORS = new Set([
  'automoderator',
  '[deleted]',
  'moderator',
]);

function isNoiseAuthor(author?: string): boolean {
  if (!author) return false;
  const a = author.replace(/^\/u\//i, '').toLowerCase();
  return BOT_AUTHORS.has(a) || a.endsWith('_bot') || a.includes('automod');
}

/** Collapse comment permalink to parent post URL when possible */
export function threadUrl(url: string): string {
  try {
    const u = new URL(url);
    // /r/x/comments/ID/slug/commentId/ → /r/x/comments/ID/slug/
    const m = u.pathname.match(/^(.*?\/comments\/[^/]+\/[^/]+)(?:\/.*)?$/);
    if (m) {
      u.pathname = m[1].endsWith('/') ? m[1] : `${m[1]}/`;
      u.search = '';
      u.hash = '';
      return u.toString();
    }
  } catch {
    /* keep */
  }
  return url;
}

function itemTitle(item: RedditItem): string {
  if (item.title?.trim()) return item.title.trim();
  const body = (item.body || '').replace(/\s+/g, ' ').trim();
  return body.slice(0, 100) || '(no title)';
}

function itemSnippet(item: RedditItem): string {
  const body = (item.body || item.title || '').replace(/\s+/g, ' ').trim();
  return body.slice(0, 220);
}

function rankScore(item: RedditItem, signal?: RedditSignal): number {
  let s = (signal?.score ?? 0) + (item.score || 0) + Math.min(item.numComments || 0, 50) * 0.2;
  if (item.type === 'post') s += 8;
  if (item.brandHits?.length) s += 15;
  if (item.competitorHits?.length) s += 5 + Math.min(item.competitorHits.length, 4) * 2;
  // General buying-advice subreddits slightly preferred
  const sub = (item.subreddit || '').toLowerCase();
  if (['buyitforlife', 'frugal', 'espresso', 'coffee', 'homeimprovement'].includes(sub)) {
    s += 3;
  }
  return s;
}

function pickKind(item: RedditItem, signal?: RedditSignal): RedditOutreachTarget['kind'] {
  if (signal?.kind) return signal.kind;
  if (item.brandHits?.length && item.competitorHits?.length) return 'mixed';
  if (item.brandHits?.length) return 'brand-mention';
  if (item.competitorHits?.length) return 'competitor-mention';
  return 'pain-point';
}

function whyFor(item: RedditItem, signal?: RedditSignal): string {
  const parts: string[] = [];
  if (item.brandHits?.length) parts.push(`brand: ${item.brandHits.join(', ')}`);
  if (item.competitorHits?.length) parts.push(`competitors: ${item.competitorHits.join(', ')}`);
  if (signal?.kind) parts.push(signal.kind);
  if (item.type === 'comment') parts.push('reply to comment');
  else parts.push('thread');
  return parts.join(' · ') || 'relevant discussion';
}

/**
 * Rank unique thread URLs for human outreach.
 * Dedupes to parent post URL so the team gets one entry per thread by default.
 * Pass `preferComments: true` to keep deep comment links when signal is strong.
 */
export function buildRedditOutreachList(
  snapshot: RedditSnapshot,
  opts: { limit?: number; preferComments?: boolean } = {},
): RedditOutreachTarget[] {
  const limit = opts.limit ?? 25;
  const preferComments = opts.preferComments ?? false;

  const signalByItem = new Map<string, RedditSignal>();
  for (const s of snapshot.signals || []) {
    const prev = signalByItem.get(s.itemId);
    if (!prev || s.score > prev.score) signalByItem.set(s.itemId, s);
  }

  const byThread = new Map<string, RedditOutreachTarget>();

  for (const item of snapshot.items || []) {
    if (!item.url) continue;
    if (isNoiseAuthor(item.author)) continue;

    const signal = signalByItem.get(item.id);
    // Need some relevance: signal, competitor, brand, or pain-ish source
    const relevant =
      Boolean(signal) ||
      (item.brandHits?.length ?? 0) > 0 ||
      (item.competitorHits?.length ?? 0) > 0;
    if (!relevant) continue;

    const score = rankScore(item, signal);
    if (score < 5) continue;

    const parent = threadUrl(item.url);
    const url = preferComments && item.type === 'comment' ? item.url : parent;

    const target: RedditOutreachTarget = {
      url,
      entryType: item.type,
      subreddit: item.subreddit,
      title: itemTitle(item),
      snippet: itemSnippet(item),
      kind: pickKind(item, signal),
      score,
      competitorHits: item.competitorHits || [],
      brandHits: item.brandHits || [],
      why: whyFor(item, signal),
    };

    const key = parent;
    const prev = byThread.get(key);
    if (!prev || target.score > prev.score) {
      byThread.set(key, target);
    }
  }

  return [...byThread.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

export function renderRedditOutreachMarkdown(
  siteId: string,
  snapshot: RedditSnapshot,
  targets: RedditOutreachTarget[],
): string {
  const lines: string[] = [
    `# Reddit outreach — ${siteId}`,
    '',
    `Generated from snapshot \`${snapshot.meta.generatedAt}\` · ${targets.length} threads`,
    '',
    'Human follow-up only. Be helpful, disclose affiliation where appropriate, no spam.',
    '',
    '| # | Sub | Kind | Why | Link |',
    '|---|-----|------|-----|------|',
  ];

  targets.forEach((t, i) => {
    const sub = t.subreddit ? `r/${t.subreddit}` : '—';
    const title = t.title.replace(/\|/g, '/').slice(0, 60);
    lines.push(
      `| ${i + 1} | ${sub} | ${t.kind} | ${t.why.replace(/\|/g, '/')} | [${title}](${t.url}) |`,
    );
  });

  lines.push('', '## Details', '');
  targets.forEach((t, i) => {
    lines.push(`### ${i + 1}. ${t.title}`);
    lines.push('');
    lines.push(`- **URL:** ${t.url}`);
    if (t.subreddit) lines.push(`- **Subreddit:** r/${t.subreddit}`);
    lines.push(`- **Kind:** ${t.kind}`);
    lines.push(`- **Why:** ${t.why}`);
    lines.push(`- **Score:** ${t.score.toFixed(1)}`);
    lines.push(`- **Snippet:** ${t.snippet}`);
    lines.push('');
  });

  return lines.join('\n');
}
