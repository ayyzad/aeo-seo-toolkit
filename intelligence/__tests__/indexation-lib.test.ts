import { describe, it, expect } from 'vitest';
import { classifyInspection, buildStatus, summarize, ISSUE_ORDER } from '../indexation-lib.js';
import type { UrlInspection } from '../../shared/lib/url-inspection.js';

const base = (over: Partial<UrlInspection> = {}): UrlInspection => ({
  url: 'https://brewline.example/blog/x',
  verdict: 'PASS',
  coverageState: 'Submitted and indexed',
  lastCrawlTime: '2026-08-20T00:00:00Z',
  googleCanonical: 'https://brewline.example/blog/x',
  userCanonical: 'https://brewline.example/blog/x',
  robotsTxtState: 'ALLOWED',
  indexingState: 'INDEXING_ALLOWED',
  pageFetchState: 'SUCCESSFUL',
  sitemaps: ['https://brewline.example/sitemap.xml'],
  ...over,
});

describe('classifyInspection', () => {
  it('passes a normally indexed page', () => {
    expect(classifyInspection(base())).toBe('ok');
  });

  it('recognises the three not-indexed states Google distinguishes', () => {
    expect(classifyInspection(base({ verdict: 'NEUTRAL', coverageState: 'URL is unknown to Google' }))).toBe(
      'never-discovered',
    );
    expect(
      classifyInspection(base({ verdict: 'NEUTRAL', coverageState: 'Discovered - currently not indexed' })),
    ).toBe('discovered-not-indexed');
    expect(classifyInspection(base({ verdict: 'NEUTRAL', coverageState: 'Crawled - currently not indexed' }))).toBe(
      'crawled-not-indexed',
    );
  });

  it('keeps intentional redirects out of the crawl-priority bucket', () => {
    const redirected = base({ verdict: 'NEUTRAL', coverageState: 'Page with redirect',
      googleCanonical: 'https://brewline.example/token', userCanonical: 'https://brewline.example/token' });
    expect(classifyInspection(redirected)).toBe('redirect');
    const summary = summarize([buildStatus('old-url', redirected, { impressions: 1936 })]);
    expect(summary.byIssue.redirect).toHaveLength(1);
    expect(summary.lostGround).toHaveLength(0);
  });

  it('does not guess a crawl-priority issue for unknown coverage text', () => {
    expect(classifyInspection(base({ verdict: 'NEUTRAL', coverageState: 'New Google state' }))).toBe('error');
  });

  it('flags a canonical Google disagrees with', () => {
    const s = base({
      googleCanonical: 'https://brewline.example/blog/other',
      userCanonical: 'https://brewline.example/blog/x',
    });
    expect(classifyInspection(s)).toBe('canonical-mismatch');
  });

  it('ignores cosmetic canonical differences (www, trailing slash, case)', () => {
    const s = base({
      googleCanonical: 'https://www.brewline.example/blog/X/',
      userCanonical: 'https://brewline.example/blog/x',
    });
    expect(classifyInspection(s)).toBe('ok');
  });

  it('reports blocking before anything else', () => {
    expect(classifyInspection(base({ robotsTxtState: 'DISALLOWED', verdict: 'FAIL' }))).toBe('blocked');
    expect(classifyInspection(base({ indexingState: 'BLOCKED_BY_META_TAG', verdict: 'FAIL' }))).toBe('blocked');
  });

  it('surfaces API failures rather than calling them not-indexed', () => {
    expect(classifyInspection(base({ error: 'quota exceeded', verdict: 'ERROR' }))).toBe('error');
  });

  it('flags a page Google could not fetch', () => {
    expect(
      classifyInspection(base({ verdict: 'FAIL', pageFetchState: 'SOFT_404', coverageState: '' })),
    ).toBe('fetch-error');
  });
});

describe('buildStatus', () => {
  it('marks a crawl older than the threshold as stale', () => {
    const s = buildStatus('x', base({ lastCrawlTime: '2026-06-01T00:00:00Z' }), { staleBefore: '2026-07-01' });
    expect(s.stale).toBe(true);
  });

  it('never calls a non-indexed page stale — the issue is the issue', () => {
    const s = buildStatus(
      'x',
      base({ verdict: 'NEUTRAL', coverageState: 'URL is unknown to Google', lastCrawlTime: '' }),
      { staleBefore: '2026-07-01' },
    );
    expect(s.stale).toBe(false);
    expect(s.issue).toBe('never-discovered');
  });
});

describe('summarize', () => {
  const statuses = [
    buildStatus('indexed-fine', base(), { impressions: 500 }),
    buildStatus('never-seen', base({ verdict: 'NEUTRAL', coverageState: 'URL is unknown to Google' }), {
      impressions: 0,
    }),
    buildStatus('dropped-out', base({ verdict: 'NEUTRAL', coverageState: 'Crawled - currently not indexed' }), {
      impressions: 1165,
    }),
    buildStatus('quiet-and-unknown', base({ verdict: 'NEUTRAL', coverageState: 'URL is unknown to Google' }), {
      impressions: 0,
    }),
    buildStatus('api-broke', base({ error: 'quota', verdict: 'ERROR' }), { impressions: 0 }),
  ];

  it('separates pages that never earned anything from pages that lost ground', () => {
    const s = summarize(statuses);
    expect(s.total).toBe(5);
    expect(s.indexed).toBe(1);
    expect(s.earningNothing.map((x) => x.slug)).toEqual(['never-seen', 'quiet-and-unknown']);
    expect(s.lostGround.map((x) => x.slug)).toEqual(['dropped-out']);
  });

  it('excludes inspection failures from both buckets', () => {
    const s = summarize(statuses);
    expect(s.earningNothing.some((x) => x.slug === 'api-broke')).toBe(false);
    expect(s.lostGround.some((x) => x.slug === 'api-broke')).toBe(false);
    expect(s.byIssue.error).toHaveLength(1);
  });

  it('buckets every status exactly once', () => {
    const s = summarize(statuses);
    const counted = ISSUE_ORDER.reduce((n, issue) => n + s.byIssue[issue].length, 0);
    expect(counted).toBe(statuses.length);
  });
});
