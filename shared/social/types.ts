/**
 * Social organic measurement domain (Firecrawl ScrapeCreators reads of own + competitor accounts).
 * Complements GSC/GA4: what competitors post and what earns engagement, not search demand.
 */

export type SocialPlatform = 'instagram' | 'tiktok' | 'facebook';

export type SocialAccountRole = 'own' | 'competitor';

export interface SocialAccountConfig {
  /** Stable id e.g. "steamwell-instagram", "grindhouse-tiktok" */
  id: string;
  role: SocialAccountRole;
  platform: SocialPlatform;
  /** @handle or username without @ */
  username: string;
  /** Optional display name */
  label?: string;
  /** Competitor brand name for reporting */
  brand?: string;
  /** Disable without deleting */
  enabled?: boolean;
}

export interface SocialRegistry {
  /** Retired Apify actor ids: posts now come from Firecrawl (ScrapeCreators); kept so old configs load. */
  actors: {
    instagram: string;
    /** Prefer clockworks/tiktok-scraper (subtitles) over free-tiktok-scraper */
    tiktok: string;
    /** Required — Facebook page posts are first-class, not optional */
    facebook: string;
  };
  /** Max posts to pull per account per run */
  resultsLimit: number;
  accounts: SocialAccountConfig[];
}

export interface SocialPost {
  id: string;
  accountId: string;
  role: SocialAccountRole;
  platform: SocialPlatform;
  username: string;
  brand?: string;
  url?: string;
  /** On-screen caption / description */
  caption?: string;
  /**
   * Spoken or auto-generated subtitle/transcript text when the actor returns it
   * (TikTok subtitles, etc.). Used for theme matching — not just the caption.
   */
  transcript?: string;
  publishedAt?: string;
  /** Public engagement (not always true "reach") */
  metrics: {
    likes: number;
    comments: number;
    shares: number;
    views: number;
    /** likes+comments+shares (views excluded — scale differs by platform) */
    engagement: number;
  };
  /** Blog page ids detected in caption/links/transcript */
  linkedPageIds: string[];
  raw?: Record<string, unknown>;
}

export interface SocialAccountSummary {
  accountId: string;
  role: SocialAccountRole;
  platform: SocialPlatform;
  username: string;
  brand?: string;
  posts: number;
  totalLikes: number;
  totalComments: number;
  totalShares: number;
  totalViews: number;
  totalEngagement: number;
  avgEngagement: number;
  topPost?: SocialPost;
}

export interface SocialSnapshotMeta {
  siteId: string;
  generatedAt: string;
  /** 'apify' in snapshots written before the move to Firecrawl. */
  source: 'apify' | 'firecrawl';
  schemaVersion: 1;
  accountsScraped: number;
  accountsFailed: number;
}

export interface SocialSnapshot {
  meta: SocialSnapshotMeta;
  posts: SocialPost[];
  byAccount: SocialAccountSummary[];
  /** Top posts overall by engagement */
  topPosts: SocialPost[];
  /** Own vs competitor engagement totals by platform */
  competitive: Array<{
    platform: SocialPlatform;
    ownEngagement: number;
    competitorEngagement: number;
    ownPosts: number;
    competitorPosts: number;
  }>;
}
