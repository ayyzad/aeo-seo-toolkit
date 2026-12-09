import { google } from 'googleapis';
import { mapLimit } from './concurrency.js';
import { getGoogleAuth } from './google-auth.js';
import { canonicalPagePath, pageMatchRegex } from '../seo/ids.js';

function getAuth() {
  return getGoogleAuth();
}

export interface GscRow {
  keys: string[];
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface GscQueryOptions {
  siteUrl: string;
  startDate: string;
  endDate: string;
  dimensions?: string[];
  rowLimit?: number;
  /** `contains` match on the page URL — also matches longer slugs sharing the prefix. Prefer pageRegex. */
  pageFilter?: string;
  /** `includingRegex` match on the page URL (RE2). See pageMatchRegex(). */
  pageRegex?: string;
  queryFilter?: string;
}

export async function querySearchAnalytics(opts: GscQueryOptions): Promise<GscRow[]> {
  const auth = getAuth();
  const searchconsole = google.searchconsole({ version: 'v1', auth });

  const requestBody: any = {
    startDate: opts.startDate,
    endDate: opts.endDate,
    dimensions: opts.dimensions || ['query', 'page'],
    rowLimit: opts.rowLimit || 1000,
  };

  const filters: any[] = [];
  if (opts.pageFilter) {
    filters.push({ dimension: 'page', operator: 'contains', expression: opts.pageFilter });
  }
  if (opts.pageRegex) {
    filters.push({ dimension: 'page', operator: 'includingRegex', expression: opts.pageRegex });
  }
  if (opts.queryFilter) {
    filters.push({ dimension: 'query', operator: 'contains', expression: opts.queryFilter });
  }
  if (filters.length > 0) {
    requestBody.dimensionFilterGroups = [{ filters }];
  }

  const res = await searchconsole.searchanalytics.query({
    siteUrl: opts.siteUrl,
    requestBody,
  });

  return (res.data.rows || []).map((row: any) => ({
    keys: row.keys || [],
    clicks: row.clicks || 0,
    impressions: row.impressions || 0,
    ctr: row.ctr || 0,
    position: row.position || 0,
  }));
}

export interface SegmentTotals {
  /** GSC value: device = DESKTOP/MOBILE/TABLET; country = ISO-3166-1 alpha-3 lowercase (usa, can, gbr, …) */
  segment: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

/**
 * Totals split by a single GSC dimension (device or country), optionally
 * restricted to pages matching `pageRegex`. Sorted by impressions.
 */
export async function getSegmentTotals(
  siteUrl: string,
  startDate: string,
  endDate: string,
  dimension: 'device' | 'country',
  opts: { pageRegex?: string; rowLimit?: number } = {},
): Promise<SegmentTotals[]> {
  const rows = await querySearchAnalytics({
    siteUrl,
    startDate,
    endDate,
    dimensions: [dimension],
    rowLimit: opts.rowLimit ?? 250,
    pageRegex: opts.pageRegex,
  });
  return rows
    .map((r) => ({
      segment: dimension === 'device' ? r.keys[0].toUpperCase() : r.keys[0].toLowerCase(),
      clicks: r.clicks,
      impressions: r.impressions,
      ctr: r.ctr,
      position: r.position,
    }))
    .sort((a, b) => b.impressions - a.impressions);
}

export interface PageTotals {
  /** Canonical URL (apex host, no query/fragment) */
  page: string;
  /** Canonical path, e.g. /blog/my-post or /token */
  path: string;
  /** Blog slug (path under /blog/), empty for non-blog pages */
  slug: string;
  impressions: number;
  clicks: number;
  ctr: number;
  /** Impression-weighted average position */
  position: number;
  /** How many raw GSC rows (www/apex/?/# variants) were merged */
  variants: number;
}

/**
 * Merge raw page rows into one record per canonical page. GSC returns the
 * www and apex hosts, `?srsltid=` landings and `#fragment` jump links as
 * separate rows; left unmerged, one article became four "pages" with the
 * impressions split between them and a different winner in every consumer.
 */
export function aggregatePageRows(
  rows: GscRow[],
  opts: { blogOnly?: boolean } = {},
): PageTotals[] {
  const blogOnly = opts.blogOnly ?? true;
  const byPath = new Map<
    string,
    { page: string; imp: number; clk: number; posW: number; posN: number; variants: number }
  >();

  for (const r of rows) {
    const url = r.keys[0] ?? '';
    const path = canonicalPagePath(url);
    if (blogOnly && !path.startsWith('/blog/')) continue;
    let host = '';
    try {
      host = new URL(url).hostname.replace(/^www\./i, '');
    } catch {
      /* path-only key */
    }
    const acc = byPath.get(path) ?? {
      page: host ? `https://${host}${path}` : path,
      imp: 0,
      clk: 0,
      posW: 0,
      posN: 0,
      variants: 0,
    };
    acc.imp += r.impressions;
    acc.clk += r.clicks;
    acc.variants++;
    if (r.impressions > 0 && r.position > 0) {
      acc.posW += r.position * r.impressions;
      acc.posN += r.impressions;
    }
    byPath.set(path, acc);
  }

  return [...byPath.entries()]
    .map(([path, a]) => ({
      page: a.page,
      path,
      slug: path.startsWith('/blog/') ? path.slice('/blog/'.length) : '',
      impressions: a.imp,
      clicks: a.clk,
      ctr: a.imp > 0 ? a.clk / a.imp : 0,
      position: a.posN > 0 ? a.posW / a.posN : 0,
      variants: a.variants,
    }))
    .sort((a, b) => b.impressions - a.impressions);
}

/** One page-dimension pull, merged per canonical page. No per-page follow-up calls. */
export async function getPageTotals(
  siteUrl: string,
  startDate: string,
  endDate: string,
  opts: { blogOnly?: boolean; minImpressions?: number; rowLimit?: number } = {},
): Promise<PageTotals[]> {
  const rows = await querySearchAnalytics({
    siteUrl,
    startDate,
    endDate,
    dimensions: ['page'],
    rowLimit: opts.rowLimit ?? 5000,
  });
  const min = opts.minImpressions ?? 0;
  return aggregatePageRows(rows, { blogOnly: opts.blogOnly }).filter((p) => p.impressions >= min);
}

export interface PagePerformance {
  page: string;
  slug: string;
  path?: string;
  variants?: number;
  impressions: number;
  clicks: number;
  ctr: number;
  position: number;
  topQueries: Array<{ query: string; impressions: number; clicks: number; position: number }>;
}

/**
 * Per-page performance with top queries for each page. Pages are canonical
 * (variants merged) and the query lookup uses an exact-page regex so a
 * slug never picks up queries from a longer slug that shares its prefix.
 */
export async function getPagePerformance(
  siteUrl: string,
  startDate: string,
  endDate: string,
  minImpressions = 20,
  opts: { blogOnly?: boolean; topQueries?: number } = {},
): Promise<PagePerformance[]> {
  const totals = await getPageTotals(siteUrl, startDate, endDate, {
    blogOnly: opts.blogOnly ?? true,
    minImpressions,
  });

  // Bounded concurrency to respect GSC quota.
  const results = await mapLimit(totals, 4, async (page) => {
    const queryRows = await querySearchAnalytics({
      siteUrl,
      startDate,
      endDate,
      dimensions: ['query'],
      pageRegex: pageMatchRegex(page.page),
      rowLimit: opts.topQueries ?? 10,
    });

    return {
      page: page.page,
      slug: page.slug,
      path: page.path,
      variants: page.variants,
      impressions: page.impressions,
      clicks: page.clicks,
      ctr: page.ctr,
      position: page.position,
      topQueries: queryRows.map((q) => ({
        query: q.keys[0],
        impressions: q.impressions,
        clicks: q.clicks,
        position: q.position,
      })),
    };
  });

  results.sort((a, b) => b.impressions - a.impressions);
  return results;
}

export interface DailyMetric {
  date: string;
  impressions: number;
  clicks: number;
  ctr: number;
  position: number;
}

/**
 * Daily time series for one page, across all of its URL variants. GSC
 * already sums the variants into one row per date when the filter matches
 * them all, which the exact-page regex does.
 */
export async function getDailyPageMetrics(
  siteUrl: string,
  pageUrl: string,
  startDate: string,
  endDate: string,
): Promise<DailyMetric[]> {
  const rows = await querySearchAnalytics({
    siteUrl,
    startDate,
    endDate,
    dimensions: ['date'],
    pageRegex: pageMatchRegex(pageUrl),
    rowLimit: 500,
  });

  return rows
    .map((row) => ({
      date: row.keys[0],
      impressions: row.impressions,
      clicks: row.clicks,
      ctr: row.ctr,
      position: row.position,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
