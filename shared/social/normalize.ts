/**
 * Normalize heterogeneous Apify actor outputs into SocialPost.
 */

import { pageIdFromUrlOrPath } from '../seo/ids.js';
import type { SocialAccountConfig, SocialPost } from './types.js';

function num(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.replace(/,/g, ''));
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function str(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim()) return v.trim();
  return undefined;
}

/**
 * Pull spoken/subtitle text from common Apify TikTok (and similar) shapes.
 * Returns undefined when the actor did not return transcripts.
 */
export function extractTranscript(item: Record<string, unknown>): string | undefined {
  const vm = (item.videoMeta as Record<string, unknown>) || {};
  const direct =
    str(item.transcript) ||
    str(item.subtitleText) ||
    str(item.subtitlesText) ||
    str(vm.transcript) ||
    str(vm.subtitleText) ||
    str(vm.subtitlesText);
  if (direct) return direct.slice(0, 8000);

  // Array of subtitle segments: [{ text }] or [{ content }]
  for (const key of ['subtitles', 'subtitleList', 'transcriptSegments'] as const) {
    const arr = item[key] ?? vm[key];
    if (Array.isArray(arr) && arr.length) {
      const parts = arr
        .map((row) => {
          if (typeof row === 'string') return row;
          if (row && typeof row === 'object') {
            const o = row as Record<string, unknown>;
            return str(o.text) || str(o.content) || str(o.subtitle) || '';
          }
          return '';
        })
        .filter(Boolean);
      if (parts.length) return parts.join(' ').slice(0, 8000);
    }
  }

  // Nested subtitleLinks sometimes only have URLs (no text) — ignore pure URLs
  return undefined;
}

/** Caption + transcript for theme matching and link extraction */
export function analysisText(post: { caption?: string; transcript?: string }): string {
  return [post.caption, post.transcript].filter(Boolean).join('\n');
}

/** Extract https URLs and /blog/ paths from caption text (a post that links to one of our pages). */
export function extractLinksFromText(text: string | undefined): string[] {
  if (!text) return [];
  const urls = text.match(/https?:\/\/[^\s)\]>"']+/gi) || [];
  const paths = text.match(/(?:^|\s)(\/blog\/[a-z0-9-/]+)/gi) || [];
  return [...urls, ...paths.map((p) => p.trim())];
}

export function linkedPageIdsFromCaption(caption: string | undefined): string[] {
  const links = extractLinksFromText(caption);
  const ids = new Set<string>();
  for (const link of links) {
    const id = pageIdFromUrlOrPath(link, { blogOnly: true });
    if (id) ids.add(id);
  }
  return [...ids];
}

/**
 * Best-effort map of one Apify dataset item → SocialPost.
 * Handles common Instagram (apify/instagram-scraper) and TikTok (clockworks/*) shapes.
 */
export function normalizeApifyItem(
  item: Record<string, unknown>,
  account: SocialAccountConfig,
): SocialPost | null {
  const platform = account.platform;

  if (platform === 'instagram') {
    return normalizeInstagram(item, account);
  }
  if (platform === 'tiktok') {
    return normalizeTiktok(item, account);
  }
  if (platform === 'facebook') {
    return normalizeFacebook(item, account);
  }
  return null;
}

function normalizeInstagram(
  item: Record<string, unknown>,
  account: SocialAccountConfig,
): SocialPost | null {
  // Skip profile-only rows without a post id
  const id =
    str(item.id) ||
    str(item.shortCode) ||
    str(item.shortcode) ||
    str(item.code);
  const url =
    str(item.url) ||
    (str(item.shortCode) ? `https://www.instagram.com/p/${item.shortCode}/` : undefined) ||
    (str(item.shortcode) ? `https://www.instagram.com/p/${item.shortcode}/` : undefined);

  // Profile scrapers sometimes return user objects — require engagement-ish fields or url
  const likes = num(item.likesCount ?? item.likes ?? item.likeCount);
  const comments = num(item.commentsCount ?? item.comments ?? item.commentCount);
  const views = num(item.videoViewCount ?? item.videoPlayCount ?? item.playCount ?? item.viewCount);
  const caption = str(item.caption ?? item.text ?? item.alt);
  const transcript = extractTranscript(item);

  if (!id && !url && likes === 0 && comments === 0 && !caption && !transcript) {
    return null;
  }

  const postId = id || url || `${account.id}:${str(item.timestamp) || Date.now()}`;
  const shares = num(item.sharesCount ?? item.shareCount);
  const engagement = likes + comments + shares;
  const textForLinks = [caption, transcript].filter(Boolean).join(' ');

  return {
    id: `ig:${postId}`,
    accountId: account.id,
    role: account.role,
    platform: 'instagram',
    username: account.username,
    brand: account.brand || account.label,
    url,
    caption,
    transcript,
    publishedAt: str(item.timestamp ?? item.takenAt ?? item.date),
    metrics: { likes, comments, shares, views, engagement },
    linkedPageIds: linkedPageIdsFromCaption(textForLinks),
  };
}

function normalizeTiktok(
  item: Record<string, unknown>,
  account: SocialAccountConfig,
): SocialPost | null {
  const id = str(item.id) || str(item.videoId) || str(item.awemeId);
  const url =
    str(item.webVideoUrl) ||
    str(item.url) ||
    str(item.videoUrl) ||
    (id && account.username
      ? `https://www.tiktok.com/@${account.username}/video/${id}`
      : undefined);

  const likes = num(item.diggCount ?? item.likes ?? item.likeCount ?? item.hearts);
  const comments = num(item.commentCount ?? item.comments ?? item.commentsCount);
  const shares = num(item.shareCount ?? item.shares ?? item.sharesCount);
  const views = num(item.playCount ?? item.plays ?? item.views ?? item.viewCount);
  const caption = str(item.text ?? item.desc ?? item.description ?? item.caption);
  const transcript = extractTranscript(item);

  if (!id && !url && likes === 0 && views === 0 && !caption && !transcript) {
    return null;
  }

  const postId = id || url || `${account.id}:${str(item.createTime) || Date.now()}`;
  const createTime = item.createTime ?? item.createTimeISO ?? item.timestamp;
  let publishedAt: string | undefined;
  if (typeof createTime === 'number') {
    // TikTok often uses unix seconds
    publishedAt = new Date(createTime > 1e12 ? createTime : createTime * 1000).toISOString();
  } else {
    publishedAt = str(createTime);
  }

  const textForLinks = [caption, transcript].filter(Boolean).join(' ');

  return {
    id: `tt:${postId}`,
    accountId: account.id,
    role: account.role,
    platform: 'tiktok',
    username: account.username,
    brand: account.brand || account.label,
    url,
    caption,
    transcript,
    publishedAt,
    metrics: {
      likes,
      comments,
      shares,
      views,
      engagement: likes + comments + shares,
    },
    linkedPageIds: linkedPageIdsFromCaption(textForLinks),
  };
}

function normalizeFacebook(
  item: Record<string, unknown>,
  account: SocialAccountConfig,
): SocialPost | null {
  const id = str(item.postId) || str(item.id) || str(item.legacyId);
  const url = str(item.url) || str(item.postUrl) || str(item.facebookUrl);
  const likes = num(item.likes ?? item.likesCount ?? item.reactionsCount ?? item.reactionCount);
  const comments = num(item.comments ?? item.commentsCount);
  const shares = num(item.shares ?? item.sharesCount);
  const views = num(item.viewsCount ?? item.videoViewCount);
  const caption = str(item.text ?? item.message ?? item.caption);

  if (!id && !url && likes === 0 && !caption) return null;

  const postId = id || url || `${account.id}:${str(item.time) || Date.now()}`;
  return {
    id: `fb:${postId}`,
    accountId: account.id,
    role: account.role,
    platform: 'facebook',
    username: account.username,
    brand: account.brand || account.label,
    url,
    caption,
    publishedAt: str(item.time ?? item.timestamp ?? item.date),
    metrics: {
      likes,
      comments,
      shares,
      views,
      engagement: likes + comments + shares,
    },
    linkedPageIds: linkedPageIdsFromCaption(caption),
  };
}

export function buildAccountSummaries(
  posts: SocialPost[],
  accounts: SocialAccountConfig[],
): import('./types.js').SocialAccountSummary[] {
  return accounts.map((account) => {
    const accountPosts = posts.filter((p) => p.accountId === account.id);
    const totalLikes = accountPosts.reduce((s, p) => s + p.metrics.likes, 0);
    const totalComments = accountPosts.reduce((s, p) => s + p.metrics.comments, 0);
    const totalShares = accountPosts.reduce((s, p) => s + p.metrics.shares, 0);
    const totalViews = accountPosts.reduce((s, p) => s + p.metrics.views, 0);
    const totalEngagement = accountPosts.reduce((s, p) => s + p.metrics.engagement, 0);
    const topPost = [...accountPosts].sort(
      (a, b) => b.metrics.engagement - a.metrics.engagement,
    )[0];

    return {
      accountId: account.id,
      role: account.role,
      platform: account.platform,
      username: account.username,
      brand: account.brand || account.label,
      posts: accountPosts.length,
      totalLikes,
      totalComments,
      totalShares,
      totalViews,
      totalEngagement,
      avgEngagement: accountPosts.length ? totalEngagement / accountPosts.length : 0,
      topPost,
    };
  });
}

export function buildCompetitiveRollup(
  posts: SocialPost[],
): import('./types.js').SocialSnapshot['competitive'] {
  const platforms = new Set(posts.map((p) => p.platform));
  return [...platforms].map((platform) => {
    const subset = posts.filter((p) => p.platform === platform);
    const own = subset.filter((p) => p.role === 'own');
    const comp = subset.filter((p) => p.role === 'competitor');
    return {
      platform,
      ownEngagement: own.reduce((s, p) => s + p.metrics.engagement, 0),
      competitorEngagement: comp.reduce((s, p) => s + p.metrics.engagement, 0),
      ownPosts: own.length,
      competitorPosts: comp.length,
    };
  });
}
