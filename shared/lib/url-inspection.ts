/**
 * Google Search Console URL Inspection API.
 *
 * The only free way to ask Google "do you actually have this page?". Everything
 * else in this repo measures pages Google already serves — which silently
 * excludes the pages it never indexed, and those are the ones earning nothing.
 *
 * Quota: 2,000 inspections/day and 600/minute per property.
 */

import { google } from 'googleapis';
import { getGoogleAuth } from './google-auth.js';

export interface UrlInspection {
  url: string;
  /** PASS | PARTIAL | FAIL | NEUTRAL | VERDICT_UNSPECIFIED */
  verdict: string;
  /** Human-readable state, e.g. "Submitted and indexed", "URL is unknown to Google" */
  coverageState: string;
  /** ISO timestamp, '' when never crawled */
  lastCrawlTime: string;
  /** What Google picked as canonical (may differ from ours — that alone can explain a missing page) */
  googleCanonical: string;
  /** The canonical our page declares */
  userCanonical: string;
  robotsTxtState: string;
  indexingState: string;
  pageFetchState: string;
  /** Whether the URL is in a submitted sitemap, per Google */
  sitemaps: string[];
  /** Set when the API call itself failed */
  error?: string;
}

const EMPTY: Omit<UrlInspection, 'url' | 'error'> = {
  verdict: 'ERROR',
  coverageState: '',
  lastCrawlTime: '',
  googleCanonical: '',
  userCanonical: '',
  robotsTxtState: '',
  indexingState: '',
  pageFetchState: '',
  sitemaps: [],
};

/** True when the error means we should stop rather than keep burning quota. */
export function isFatalInspectionError(message: string): boolean {
  return /quota|rate limit|permission|403|401/i.test(message);
}

export async function inspectUrl(siteUrl: string, url: string): Promise<UrlInspection> {
  const auth = getGoogleAuth();
  const searchconsole = google.searchconsole({ version: 'v1', auth });
  try {
    const res = await searchconsole.urlInspection.index.inspect({
      requestBody: { inspectionUrl: url, siteUrl },
    });
    const r = res.data.inspectionResult?.indexStatusResult ?? {};
    return {
      url,
      verdict: r.verdict ?? 'VERDICT_UNSPECIFIED',
      coverageState: r.coverageState ?? '',
      lastCrawlTime: r.lastCrawlTime ?? '',
      googleCanonical: r.googleCanonical ?? '',
      userCanonical: r.userCanonical ?? '',
      robotsTxtState: r.robotsTxtState ?? '',
      indexingState: r.indexingState ?? '',
      pageFetchState: r.pageFetchState ?? '',
      sitemaps: r.sitemap ?? [],
    };
  } catch (err: any) {
    return { url, ...EMPTY, error: String(err?.message ?? err).slice(0, 160) };
  }
}
