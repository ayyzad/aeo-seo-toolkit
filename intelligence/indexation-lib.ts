/**
 * Turning URL Inspection results into the two questions worth asking:
 * which pages is Google not serving, and which of those cost us something.
 *
 * A page that was never indexed reads identically to a page nobody searches
 * for — both are simply absent from every GSC report. Joining inspection
 * state to impressions separates them.
 */

import type { UrlInspection } from '../shared/lib/url-inspection.js';

export type IndexIssue =
  | 'ok'
  | 'never-discovered'
  | 'discovered-not-indexed'
  | 'crawled-not-indexed'
  | 'redirect'
  | 'canonical-mismatch'
  | 'blocked'
  | 'fetch-error'
  | 'error';

export interface PageIndexStatus extends UrlInspection {
  slug: string;
  /** Impressions over the comparison window, when known. */
  impressions: number;
  issue: IndexIssue;
  /** Crawled, but not since `staleBefore`. */
  stale: boolean;
}

export const ISSUE_LABEL: Record<IndexIssue, string> = {
  ok: 'Indexed',
  'never-discovered': 'Never discovered — Google has no record of the URL',
  'discovered-not-indexed': 'Discovered, not indexed — known but deprioritised',
  'crawled-not-indexed': 'Crawled, not indexed — Google saw it and declined',
  redirect: 'Redirect — Google indexes the destination URL instead',
  'canonical-mismatch': 'Canonical mismatch — Google indexed a different URL',
  blocked: 'Blocked — robots.txt or noindex',
  'fetch-error': 'Fetch error — Google could not load the page',
  error: 'Inspection failed or returned an unclassified state',
};

/** Ordered worst-first for reporting. */
export const ISSUE_ORDER: IndexIssue[] = [
  'never-discovered',
  'crawled-not-indexed',
  'redirect',
  'discovered-not-indexed',
  'canonical-mismatch',
  'blocked',
  'fetch-error',
  'error',
  'ok',
];

function normalizeUrl(u: string): string {
  return u.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/+$/, '').toLowerCase();
}

export function classifyInspection(inspection: UrlInspection): IndexIssue {
  if (inspection.error) return 'error';

  const coverage = inspection.coverageState.toLowerCase();
  const robots = inspection.robotsTxtState.toUpperCase();
  const indexing = inspection.indexingState.toUpperCase();

  if (robots === 'DISALLOWED' || indexing === 'BLOCKED_BY_META_TAG' || indexing === 'BLOCKED_BY_HTTP_HEADER') {
    return 'blocked';
  }
  if (coverage.includes('unknown to google')) return 'never-discovered';
  if (coverage.includes('page with redirect')) return 'redirect';
  if (coverage.includes('discovered') && coverage.includes('not indexed')) return 'discovered-not-indexed';
  if (coverage.includes('crawled') && coverage.includes('not indexed')) return 'crawled-not-indexed';

  const fetchState = inspection.pageFetchState.toUpperCase();
  if (fetchState && fetchState !== 'SUCCESSFUL' && inspection.verdict !== 'PASS') return 'fetch-error';

  // Google choosing a different canonical is why a page can be live, crawled
  // and still absent from search under its own URL.
  if (
    inspection.googleCanonical &&
    inspection.userCanonical &&
    normalizeUrl(inspection.googleCanonical) !== normalizeUrl(inspection.userCanonical)
  ) {
    return 'canonical-mismatch';
  }

  if (inspection.verdict === 'PASS') return 'ok';
  // An unfamiliar coverage state must not be presented as a crawl-priority issue.
  return 'error';
}

export function buildStatus(
  slug: string,
  inspection: UrlInspection,
  opts: { impressions?: number; staleBefore?: string } = {},
): PageIndexStatus {
  const issue = classifyInspection(inspection);
  const crawlDay = inspection.lastCrawlTime.slice(0, 10);
  return {
    ...inspection,
    slug,
    impressions: opts.impressions ?? 0,
    issue,
    stale: issue === 'ok' && !!crawlDay && !!opts.staleBefore && crawlDay < opts.staleBefore,
  };
}

export interface IndexationSummary {
  total: number;
  indexed: number;
  byIssue: Record<IndexIssue, PageIndexStatus[]>;
  /** Not indexed AND never earned an impression — fully wasted production. */
  earningNothing: PageIndexStatus[];
  /** Not indexed but has impression history — it dropped out of the index. */
  lostGround: PageIndexStatus[];
  stale: PageIndexStatus[];
}

export function summarize(statuses: PageIndexStatus[]): IndexationSummary {
  const byIssue = Object.fromEntries(ISSUE_ORDER.map((i) => [i, [] as PageIndexStatus[]])) as Record<
    IndexIssue,
    PageIndexStatus[]
  >;
  for (const s of statuses) byIssue[s.issue].push(s);

  const notIndexed = statuses.filter((s) => s.issue !== 'ok' && s.issue !== 'error' && s.issue !== 'redirect');
  return {
    total: statuses.length,
    indexed: byIssue.ok.length,
    byIssue,
    earningNothing: notIndexed
      .filter((s) => s.impressions === 0)
      .sort((a, b) => a.slug.localeCompare(b.slug)),
    lostGround: notIndexed.filter((s) => s.impressions > 0).sort((a, b) => b.impressions - a.impressions),
    stale: statuses.filter((s) => s.stale).sort((a, b) => a.lastCrawlTime.localeCompare(b.lastCrawlTime)),
  };
}

/** The one-line reason a given issue happens, and what actually fixes it. */
export const ISSUE_FIX: Record<IndexIssue, string> = {
  ok: '',
  'never-discovered':
    'Google has no path to it. Link it from an indexed page, confirm it is in the sitemap with a lastmod, and request indexing in Search Console.',
  'discovered-not-indexed':
    'Google knows the URL but has not prioritised crawling it. Internal links from stronger pages are the lever; sitemap presence alone is not enough.',
  'crawled-not-indexed':
    'A quality/duplication judgement, not a crawl problem. Consolidate near-duplicates or make the page substantially more distinctive — refreshing wording rarely flips this.',
  redirect:
    'Check the redirect destination and whether consolidation was intentional. Judge search performance on the destination before proposing a fix.',
  'canonical-mismatch':
    'Google picked a different canonical. Check for duplicate URLs (www/apex, query variants) and make internal links point at one form.',
  blocked: 'robots.txt or a noindex directive is excluding it — fix the directive if the page should rank.',
  'fetch-error': 'Google could not load the page. Check the response for crawlers specifically.',
  error: 'Check the raw coverage state and inspection error before deciding what action to take.',
};
