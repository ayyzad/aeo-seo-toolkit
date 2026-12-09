/**
 * SEO measurement domain — shared vocabulary for GSC + GA4 (+ later optimizers).
 *
 * Principles:
 * - Page is the join hub (PageId = blog slug).
 * - GSC and GA4 metrics are separate facets on a windowed observation — never merge into one "clicks" field.
 * - Opportunities are derived, typed actions with provenance.
 */

import type { PageId, QueryId, SiteId, WindowId, OpportunityId } from './ids.js';

export type { PageId, QueryId, SiteId, WindowId, OpportunityId };

// ── Metric provenance ───────────────────────────────────────────────────

export type MetricSource = 'gsc' | 'ga4' | 'derived' | 'sanity' | 'cluster-registry';

/** Inclusive calendar window for all metrics in a snapshot. */
export interface MetricWindow {
  id: WindowId;
  startDate: string;
  endDate: string;
  /** Human label e.g. "4w", "12w", "last-7d" */
  label?: string;
}

// ── Core entities ───────────────────────────────────────────────────────

export type ClusterRole = 'hub' | 'spoke' | 'standalone';

/** Content page we care about for SEO (usually a blog post). */
export interface PageRef {
  id: PageId;
  siteId: SiteId;
  /** Canonical path /blog/{id} */
  path: string;
  /** Absolute URL when known */
  url?: string;
  /** Topic cluster id from clusters.json / Sanity */
  clusterId?: string | null;
  clusterRole?: ClusterRole | null;
  /** Sanity document id when known */
  sanityId?: string | null;
  title?: string | null;
}

/** A search query string as an entity. */
export interface SearchQuery {
  id: QueryId;
  /** Original (or best-seen) text */
  text: string;
  shape: QueryShape;
}

export type QueryShape = 'keyword' | 'question' | 'long-nl';

// ── Windowed metrics (never mix sources in one bag) ─────────────────────

/** SERP-side metrics from Search Console for one page in a window. */
export interface GscPageMetrics {
  source: 'gsc';
  windowId: WindowId;
  pageId: PageId;
  impressions: number;
  clicks: number;
  /** 0–1 */
  ctr: number;
  /** Average position (1 = top) */
  position: number;
}

/** Post-click organic metrics from GA4 for one landing page in a window. */
export interface Ga4OrganicMetrics {
  source: 'ga4';
  windowId: WindowId;
  pageId: PageId;
  /** Landing path as reported by GA4 */
  path: string;
  sessions: number;
  engagedSessions: number;
  /** 0–1 */
  engagementRate: number;
  bounceRate: number;
  /** Seconds */
  avgSessionDuration: number;
  screenPageViews: number;
  keyEvents: number;
  channel: 'Organic Search';
}

/**
 * Conversions for one landing page across ALL channels, from the GA4 primary key event
 * (site.analytics.primaryKeyEvent). Vendor-neutral: an attribution connector (Singular, …)
 * writes the same two numbers under its own observation. See docs/sources/conversion-connectors.md.
 */
export interface PageConversions {
  source: 'ga4';
  windowId: WindowId;
  pageId: PageId;
  /** The GA4 event these conversions count. */
  event: string;
  /** Sessions from every channel; the organic facet above counts Organic Search only. */
  allChannelSessions: number;
  /** Fires of `event` on those sessions. */
  conversions: number;
}

/** Query × window aggregates (page optional when site-level). */
export interface GscQueryMetrics {
  source: 'gsc';
  windowId: WindowId;
  queryId: QueryId;
  text: string;
  shape: QueryShape;
  impressions: number;
  clicks: number;
  position: number;
  /** When known, primary landing page for this query in the pull */
  pageId?: PageId | null;
}

// ── Observations (joined view) ──────────────────────────────────────────

/**
 * One page in one window with both measurement facets attached.
 * This is the unit optimizers and health should prefer over raw API rows.
 */
export interface PageObservation {
  page: PageRef;
  window: MetricWindow;
  gsc: GscPageMetrics | null;
  ga4: Ga4OrganicMetrics | null;
  /** The all-channel conversion join; absent when the event is not configured or the pull failed. */
  conversions?: PageConversions | null;
}

// ── Opportunities ───────────────────────────────────────────────────────

/**
 * Actionable SEO finding derived from observations.
 * Types map to playbooks (meta rewrite, content enhance, internal links, scale).
 */
export type OpportunityType =
  | 'ctr-waste' // high GSC imp, very low SERP CTR
  | 'snippet-gap' // ctr-waste + healthy post-click engagement → fix title/meta
  | 'content-gap' // sessions but weak engagement
  | 'scale' // strong engagement + meaningful sessions
  | 'thin'; // insufficient data

export interface Opportunity {
  id: OpportunityId;
  type: OpportunityType;
  pageId: PageId;
  siteId: SiteId;
  windowId: WindowId;
  /** 0–1 rough priority for sorting (higher = act first) */
  score: number;
  reasons: string[];
  sources: MetricSource[];
  /** Optional linked query ids that drove the finding */
  queryIds?: QueryId[];
}

// ── Snapshot (materialized graph for a run) ─────────────────────────────

export interface SeoSnapshotMeta {
  siteId: SiteId;
  generatedAt: string;
  window: MetricWindow;
  gscConfigured: boolean;
  ga4Configured: boolean;
  /**
   * The conversion event behind `PageObservation.conversions`, and whether to trust it: only when the event
   * is configured, GA4 accepted it as a key event, it has data in the window and it existed for the whole
   * window. The decision rules ignore unreliable conversions and fall back to GA4 key events.
   */
  conversion?: { event: string; reliable: boolean; reason?: string };
  /** Schema version for forward compatibility */
  schemaVersion: 1;
}

export interface SeoSnapshot {
  meta: SeoSnapshotMeta;
  pages: PageObservation[];
  opportunities: Opportunity[];
  /** Optional query-shape rollup for the same window */
  queryShape?: {
    totalImpressions: number;
    totalClicks: number;
    byShape: Record<
      QueryShape,
      { queries: number; impressions: number; clicks: number; avgPosition: number }
    >;
  };
  /** Sitewide organic GA4 totals when available */
  organicTotals?: {
    sessions: number;
    engagedSessions: number;
    engagementRate: number;
    keyEvents: number;
  };
}
