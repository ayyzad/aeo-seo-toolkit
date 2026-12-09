/**
 * Join GSC page metrics with GA4 organic landing metrics by blog PageId.
 *
 * Thin adapter over shared/seo domain (PageObservation + Opportunity).
 * Prefer importing from `shared/seo` in new code.
 */

import {
  buildSeoSnapshot,
  type OpportunityType,
  type PageObservation,
} from '../shared/seo/index.js';
import type { Ga4LandingPage } from '../shared/lib/ga4.js';

export interface GscPageRow {
  slug: string;
  page?: string;
  impressions: number;
  clicks: number;
  ctr: number;
  position: number;
}

/** @deprecated Prefer OpportunityType from shared/seo */
export type OrganicFlag = OpportunityType;

export interface JoinedOrganicPage {
  slug: string;
  /** Domain page id (same as slug when normalized) */
  pageId: string;
  gsc: {
    impressions: number;
    clicks: number;
    ctr: number;
    position: number;
  };
  ga: {
    sessions: number;
    engagedSessions: number;
    engagementRate: number;
    bounceRate: number;
    avgSessionDuration: number;
    keyEvents: number;
  } | null;
  flags: OrganicFlag[];
  /** Full observation when callers need provenance */
  observation?: PageObservation;
}

export interface JoinOptions {
  siteId?: string;
  domain?: string;
  startDate?: string;
  endDate?: string;
  minImpressions?: number;
  lowCtr?: number;
  goodEngagement?: number;
  weakEngagement?: number;
  minSessionsForEngagement?: number;
  minSessionsForScale?: number;
  /** Site CTR curve (see shared/seo/ctr-curve.ts); makes ctr-waste relative to position. */
  expectedCtr?: (position: number) => number | null;
}

/**
 * Join GSC + GA4 into JoinedOrganicPage rows (domain-backed).
 */
export function joinGscAndGa4(
  gscPages: GscPageRow[],
  gaPages: Ga4LandingPage[],
  opts: JoinOptions = {},
): JoinedOrganicPage[] {
  const startDate = opts.startDate ?? '1970-01-01';
  const endDate = opts.endDate ?? '1970-01-02';

  const snapshot = buildSeoSnapshot({
    siteId: opts.siteId ?? 'example-site',
    domain: opts.domain,
    startDate,
    endDate,
    gscPages: gscPages.map((p) => ({
      slug: p.slug,
      page: p.page,
      impressions: p.impressions,
      clicks: p.clicks,
      ctr: p.ctr,
      position: p.position,
    })),
    ga4Landings: gaPages.map((g) => ({
      path: g.path,
      slug: g.slug,
      sessions: g.sessions,
      engagedSessions: g.engagedSessions,
      engagementRate: g.engagementRate,
      bounceRate: g.bounceRate,
      avgSessionDuration: g.avgSessionDuration,
      screenPageViews: g.screenPageViews,
      keyEvents: g.keyEvents,
    })),
    gscConfigured: true,
    ga4Configured: gaPages.length > 0,
    opportunityRules: {
      minImpressions: opts.minImpressions ?? 50,
      lowCtr: opts.lowCtr ?? 0.01,
      goodEngagement: opts.goodEngagement ?? 0.5,
      weakEngagement: opts.weakEngagement ?? 0.35,
      minSessionsForEngagement: opts.minSessionsForEngagement ?? 5,
      minSessionsForScale: opts.minSessionsForScale ?? 10,
      expectedCtr: opts.expectedCtr,
    },
  });

  const flagsByPage = new Map<string, OrganicFlag[]>();
  for (const opp of snapshot.opportunities) {
    const list = flagsByPage.get(opp.pageId) ?? [];
    if (!list.includes(opp.type)) list.push(opp.type);
    flagsByPage.set(opp.pageId, list);
  }

  return snapshot.pages.map((obs) => {
    const pageId = obs.page.id;
    return {
      slug: pageId,
      pageId,
      gsc: obs.gsc
        ? {
            impressions: obs.gsc.impressions,
            clicks: obs.gsc.clicks,
            ctr: obs.gsc.ctr,
            position: obs.gsc.position,
          }
        : { impressions: 0, clicks: 0, ctr: 0, position: 0 },
      ga: obs.ga4
        ? {
            sessions: obs.ga4.sessions,
            engagedSessions: obs.ga4.engagedSessions,
            engagementRate: obs.ga4.engagementRate,
            bounceRate: obs.ga4.bounceRate,
            avgSessionDuration: obs.ga4.avgSessionDuration,
            keyEvents: obs.ga4.keyEvents,
          }
        : null,
      flags: flagsByPage.get(pageId) ?? ['thin'],
      observation: obs,
    };
  });
}
