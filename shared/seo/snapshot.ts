/**
 * Build and persist SEO domain snapshots (joined GSC + GA4 observations).
 */

import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  blogPathFromPageId,
  blogUrlFromPageId,
  pageIdFromSlug,
  pageIdFromUrlOrPath,
  windowIdFromRange,
} from './ids.js';
import { classifyAllOpportunities, type OpportunityRules } from './opportunities.js';
import type {
  PageConversions,
  Ga4OrganicMetrics,
  GscPageMetrics,
  MetricWindow,
  PageObservation,
  PageRef,
  QueryShape,
  SeoSnapshot,
  SiteId,
} from './types.js';

export interface GscPageInput {
  /** Full GSC page URL or path */
  page?: string;
  slug?: string;
  impressions: number;
  clicks: number;
  ctr: number;
  position: number;
}

export interface Ga4LandingInput {
  path: string;
  slug?: string;
  sessions: number;
  engagedSessions: number;
  engagementRate: number;
  bounceRate: number;
  avgSessionDuration: number;
  screenPageViews?: number;
  keyEvents: number;
}

export interface Ga4ConversionInput {
  path: string;
  slug?: string;
  sessions: number;
  conversions: number;
}

/** The GA4 conversion join for the window: rows per landing page plus the verdict on trusting them. */
export interface ConversionJoinInput {
  event: string;
  reliable: boolean;
  reason?: string;
  rows: Ga4ConversionInput[];
}

export interface BuildSnapshotInput {
  siteId: SiteId;
  domain?: string;
  startDate: string;
  endDate: string;
  windowLabel?: string;
  gscPages: GscPageInput[];
  ga4Landings?: Ga4LandingInput[];
  gscConfigured?: boolean;
  ga4Configured?: boolean;
  organicTotals?: SeoSnapshot['organicTotals'];
  /** Optional all-channel conversions per landing page (GA4 primary key event). */
  ga4Conversions?: ConversionJoinInput;
  queryShape?: SeoSnapshot['queryShape'];
  /** Optional cluster map: pageId → clusterId */
  clusterByPageId?: Record<string, string | null | undefined>;
  opportunityRules?: OpportunityRules;
}

/**
 * Build a SeoSnapshot from raw GSC/GA4 rows (normalized + opportunities).
 */
export function buildSeoSnapshot(input: BuildSnapshotInput): SeoSnapshot {
  const window: MetricWindow = {
    id: windowIdFromRange(input.startDate, input.endDate),
    startDate: input.startDate,
    endDate: input.endDate,
    label: input.windowLabel,
  };

  const ga4Configured =
    input.ga4Configured ??
    ((input.ga4Landings?.length ?? 0) > 0 || !!input.organicTotals);
  const gscConfigured = input.gscConfigured ?? input.gscPages.length > 0;

  const gaByPage = new Map<string, Ga4OrganicMetrics>();
  for (const row of input.ga4Landings ?? []) {
    const pageId = pageIdFromSlug(row.slug || row.path);
    if (!pageId) continue;
    const metrics: Ga4OrganicMetrics = {
      source: 'ga4',
      windowId: window.id,
      pageId,
      path: row.path.split('?')[0] || row.path,
      sessions: row.sessions,
      engagedSessions: row.engagedSessions,
      engagementRate: row.engagementRate,
      bounceRate: row.bounceRate,
      avgSessionDuration: row.avgSessionDuration,
      screenPageViews: row.screenPageViews ?? 0,
      keyEvents: row.keyEvents,
      channel: 'Organic Search',
    };
    const existing = gaByPage.get(pageId);
    if (!existing) {
      gaByPage.set(pageId, metrics);
      continue;
    }
    // GA4 reports `?srsltid=` and other query-string landings as separate rows — sum them.
    const total = existing.sessions + metrics.sessions;
    const weighted = (a: number, b: number) =>
      total > 0 ? (a * existing.sessions + b * metrics.sessions) / total : 0;
    existing.bounceRate = weighted(existing.bounceRate, metrics.bounceRate);
    existing.avgSessionDuration = weighted(existing.avgSessionDuration, metrics.avgSessionDuration);
    existing.sessions = total;
    existing.engagedSessions += metrics.engagedSessions;
    existing.engagementRate = total > 0 ? existing.engagedSessions / total : 0;
    existing.screenPageViews += metrics.screenPageViews;
    existing.keyEvents += metrics.keyEvents;
  }

  // GSC rows for www/apex/?/# variants of one page are summed (impression-weighted
  // position). Dropping later variants silently lost ~4% of impressions.
  const gscByPage = new Map<string, { firstRow: GscPageInput; imp: number; clk: number; posW: number; posN: number }>();
  const order: string[] = [];
  for (const row of input.gscPages) {
    const pageId =
      pageIdFromSlug(row.slug || '') ||
      pageIdFromUrlOrPath(row.page || '', { blogOnly: true });
    if (!pageId) continue;
    const acc = gscByPage.get(pageId);
    const posW = row.impressions > 0 && row.position > 0 ? row.position * row.impressions : 0;
    const posN = row.impressions > 0 && row.position > 0 ? row.impressions : 0;
    if (!acc) {
      gscByPage.set(pageId, { firstRow: row, imp: row.impressions, clk: row.clicks, posW, posN });
      order.push(pageId);
      continue;
    }
    acc.imp += row.impressions;
    acc.clk += row.clicks;
    acc.posW += posW;
    acc.posN += posN;
  }

  // All-channel conversions per page. Query-string variants of one landing page are summed.
  const convByPage = new Map<string, PageConversions>();
  const conv = input.ga4Conversions;
  for (const row of conv?.rows ?? []) {
    const pageId = pageIdFromSlug(row.slug || row.path);
    if (!pageId) continue;
    const cur = convByPage.get(pageId) ?? {
      source: 'ga4' as const,
      windowId: window.id,
      pageId,
      event: conv!.event,
      allChannelSessions: 0,
      conversions: 0,
    };
    cur.allChannelSessions += row.sessions;
    cur.conversions += row.conversions;
    convByPage.set(pageId, cur);
  }

  const seen = new Set<string>();
  const pages: PageObservation[] = [];

  for (const pageId of order) {
    const acc = gscByPage.get(pageId)!;
    seen.add(pageId);

    const gsc: GscPageMetrics = {
      source: 'gsc',
      windowId: window.id,
      pageId,
      impressions: acc.imp,
      clicks: acc.clk,
      ctr: acc.imp > 0 ? acc.clk / acc.imp : 0,
      position: acc.posN > 0 ? acc.posW / acc.posN : 0,
    };

    pages.push({
      page: makePageRef(input.siteId, pageId, input.domain, acc.firstRow.page, input.clusterByPageId),
      window,
      gsc,
      ga4: gaByPage.get(pageId) ?? null,
      conversions: convByPage.get(pageId) ?? null,
    });
  }

  // GA-only landings
  for (const [pageId, ga4] of gaByPage) {
    if (seen.has(pageId)) continue;
    seen.add(pageId);
    pages.push({
      page: makePageRef(input.siteId, pageId, input.domain, ga4.path, input.clusterByPageId),
      window,
      gsc: null,
      ga4,
      conversions: convByPage.get(pageId) ?? null,
    });
  }

  // Pages with all-channel traffic but no GSC row and no organic landing (social, email, direct).
  for (const [pageId, c] of convByPage) {
    if (seen.has(pageId) || c.allChannelSessions <= 0) continue;
    seen.add(pageId);
    pages.push({
      page: makePageRef(input.siteId, pageId, input.domain, undefined, input.clusterByPageId),
      window,
      gsc: null,
      ga4: null,
      conversions: c,
    });
  }

  pages.sort((a, b) => {
    const ai = a.gsc?.impressions ?? 0;
    const bi = b.gsc?.impressions ?? 0;
    const as = a.ga4?.sessions ?? 0;
    const bs = b.ga4?.sessions ?? 0;
    return bi + bs * 10 - (ai + as * 10);
  });

  const opportunities = classifyAllOpportunities(pages, input.opportunityRules);

  return {
    meta: {
      siteId: input.siteId,
      generatedAt: new Date().toISOString(),
      window,
      gscConfigured,
      ga4Configured,
      ...(conv ? { conversion: { event: conv.event, reliable: conv.reliable, ...(conv.reason ? { reason: conv.reason } : {}) } } : {}),
      schemaVersion: 1,
    },
    pages,
    opportunities,
    queryShape: input.queryShape,
    organicTotals: input.organicTotals,
  };
}

function makePageRef(
  siteId: SiteId,
  pageId: string,
  domain?: string,
  urlOrPath?: string,
  clusterByPageId?: Record<string, string | null | undefined>,
): PageRef {
  const path = blogPathFromPageId(pageId);
  const url =
    (urlOrPath && /^https?:\/\//i.test(urlOrPath) ? urlOrPath.replace(/\/$/, '') : undefined) ||
    (domain ? blogUrlFromPageId(pageId, domain) : undefined);

  return {
    id: pageId,
    siteId,
    path,
    url,
    clusterId: clusterByPageId?.[pageId] ?? null,
  };
}

/** Directory for snapshots: sites/{siteId}/seo-snapshots/ */
export function snapshotDir(siteId: SiteId, cwd = process.cwd()): string {
  return resolve(cwd, 'sites', siteId, 'seo-snapshots');
}

/**
 * Write snapshot JSON. Filename: {windowId}.json plus latest.json pointer.
 * Returns absolute path written.
 */
export function writeSeoSnapshot(snapshot: SeoSnapshot, cwd = process.cwd()): string {
  const dir = snapshotDir(snapshot.meta.siteId, cwd);
  mkdirSync(dir, { recursive: true });

  const file = join(dir, `${snapshot.meta.window.id}.json`);
  const json = JSON.stringify(snapshot, null, 2) + '\n';
  writeFileSync(file, json);
  writeFileSync(join(dir, 'latest.json'), json);
  return file;
}

export function readSeoSnapshot(
  siteId: SiteId,
  windowIdOrLatest: string = 'latest',
  cwd = process.cwd(),
): SeoSnapshot | null {
  const dir = snapshotDir(siteId, cwd);
  const file =
    windowIdOrLatest === 'latest'
      ? join(dir, 'latest.json')
      : join(dir, `${windowIdOrLatest}.json`);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf-8')) as SeoSnapshot;
}

export function listSeoSnapshots(siteId: SiteId, cwd = process.cwd()): string[] {
  const dir = snapshotDir(siteId, cwd);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json') && f !== 'latest.json')
    .map((f) => f.replace(/\.json$/, ''))
    .sort();
}

/** Helper to pack query-shape report into snapshot shape. */
export function queryShapeForSnapshot(report: {
  total: { impressions: number; clicks: number };
  buckets: Record<
    QueryShape,
    { queries: number; impressions: number; clicks: number; avgPosition: number }
  >;
}): SeoSnapshot['queryShape'] {
  return {
    totalImpressions: report.total.impressions,
    totalClicks: report.total.clicks,
    byShape: {
      keyword: pick(report.buckets.keyword),
      question: pick(report.buckets.question),
      'long-nl': pick(report.buckets['long-nl']),
    },
  };
}

function pick(b: { queries: number; impressions: number; clicks: number; avgPosition: number }) {
  return {
    queries: b.queries,
    impressions: b.impressions,
    clicks: b.clicks,
    avgPosition: b.avgPosition,
  };
}
