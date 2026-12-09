import { describe, it, expect } from 'vitest';
import {
  activation,
  aggregateBy,
  breakdown,
  canonicalPath,
  dailySeries,
  delta,
  isWebsiteSource,
  joinLandingPages,
  missingCohortColumns,
  periodMature,
  priorWindow,
  retention,
  runHealth,
  scrubDetail,
  sumAggs,
  sessionSources,
} from '../singular-analytics.js';
import { BREWLINE_CATALOG, RETAINED_USERS_ID } from './fixtures/brewline-attribution.js';

const EVENT_CATALOG = BREWLINE_CATALOG.events;
// The dates a site with a known tracking history would set in SiteConfig.analytics.attribution.
const DATES = { websiteLinkLiveFrom: '2026-09-17', serverAttributionFrom: '2026-09-23' };

const id = (key: string) => EVENT_CATALOG.find((e) => e.key === key)!.id;

// Shapes copied from the live report of 2026-09-22 (website + organic rows).
const web = (over: Record<string, unknown> = {}) => ({
  app: 'Brewline',
  source: 'WebSite (Custom)',
  os: 'iOS',
  country_field: 'USA',
  tracker_campaign_name: 'direct',
  tracker_sub_campaign_name: 'N/A',
  tracker_clicks: 10,
  tracker_installs: 2,
  tracker_reengagements: null,
  [id('registration')]: { '1d': 1, '7d': 1, '30d': 1 },
  [id('brew_started')]: { '1d': 6, '7d': 9, '30d': 9 },
  [id('first_order_paid')]: { '1d': null, '7d': null, '30d': null },
  [RETAINED_USERS_ID]: { '1d': 1, '7d': null, '30d': null },
  ...over,
});

describe('units and the catalog', () => {
  it('marks exactly the backend once-per-user events (and registration) as people', () => {
    const users = EVENT_CATALOG.filter((e) => e.unit === 'users').map((e) => e.key).sort();
    expect(users).toEqual(['first_order_paid', 'referral_reward_earned', 'registration', 'reorder_7d']);
  });
  it('has unique ids', () => {
    expect(new Set(EVENT_CATALOG.map((e) => e.id)).size).toBe(EVENT_CATALOG.length);
  });
});

describe('aggregation', () => {
  it('sums numbers, and keeps an all-null period null (unknown), not 0', () => {
    const agg = aggregateBy([web(), web({ tracker_clicks: 5, tracker_installs: 1 })], () => 'k', BREWLINE_CATALOG).get('k')!;
    expect(agg).toMatchObject({ clicks: 15, installs: 3 });
    expect(agg.cohorts.brew_started).toEqual({ '1d': 12, '7d': 18, '30d': 18 });
    expect(agg.cohorts.first_order_paid).toEqual({ '1d': null, '7d': null, '30d': null });
    expect(agg.cohorts.retained).toEqual({ '1d': 2, '7d': null, '30d': null });
  });

  it('null + a number is the number', () => {
    const agg = aggregateBy(
      [web(), web({ [id('first_order_paid')]: { '1d': 1, '7d': 2, '30d': null } })],
      () => 'k',
      BREWLINE_CATALOG,
    ).get('k')!;
    expect(agg.cohorts.first_order_paid).toEqual({ '1d': 1, '7d': 2, '30d': null });
  });

  it('sumAggs keeps the same null rule', () => {
    const a = aggregateBy([web()], () => 'a', BREWLINE_CATALOG).get('a')!;
    const b = aggregateBy([web({ tracker_installs: 3 })], () => 'b', BREWLINE_CATALOG).get('b')!;
    const s = sumAggs([a, b], BREWLINE_CATALOG);
    expect(s.installs).toBe(5);
    expect(s.cohorts.first_order_paid['7d']).toBeNull();
    expect(s.cohorts.registration['7d']).toBe(2);
  });

  it('recognises the website source only', () => {
    expect(isWebsiteSource('WebSite (Custom)')).toBe(true);
    expect(isWebsiteSource('Organic')).toBe(false);
  });
});

describe('maturity', () => {
  it('a period is mature only once every install in the window has had it, plus a processing day', () => {
    expect(periodMature('2026-09-21', '1d', '2026-09-22')).toBe(false);
    expect(periodMature('2026-09-21', '1d', '2026-09-23')).toBe(true);
    expect(periodMature('2026-09-21', '7d', '2026-09-29')).toBe(true);
    expect(periodMature('2026-09-21', '7d', '2026-09-28')).toBe(false);
    expect(periodMature('2026-09-30', '30d', '2026-10-31')).toBe(true);
  });
});

describe('activation', () => {
  const agg = aggregateBy([web()], () => 'k', BREWLINE_CATALOG).get('k')!;

  it('reports people-events as a share of installs and activity-events per install', () => {
    const rows = activation(agg, '2026-09-10', '2026-10-30', BREWLINE_CATALOG);
    const reg = rows.find((r) => r.event.key === 'registration')!.cells.find((c) => c.period === '7d')!;
    expect(reg.rate).toMatchObject({ k: 1, n: 2 });
    expect(reg.perInstall).toBeNull();
    const scan = rows.find((r) => r.event.key === 'brew_started')!.cells.find((c) => c.period === '7d')!;
    expect(scan.perInstall).toBe(4.5);
    expect(scan.rate).toBeNull();
  });

  it('an unreported MATURE period is a real 0; an unreported MATURING one stays unknown', () => {
    const mature = activation(agg, '2026-09-10', '2026-10-30', BREWLINE_CATALOG).find((r) => r.event.key === 'first_order_paid')!;
    expect(mature.cells.find((c) => c.period === '7d')).toMatchObject({ value: 0, mature: true });
    const young = activation(agg, '2026-09-21', '2026-09-22', BREWLINE_CATALOG).find((r) => r.event.key === 'first_order_paid')!;
    expect(young.cells.find((c) => c.period === '7d')).toMatchObject({ value: null, rate: null, mature: false });
  });

  it('never divides by zero installs', () => {
    const none = aggregateBy([web({ tracker_installs: 0 })], () => 'k', BREWLINE_CATALOG).get('k')!;
    const cell = activation(none, '2026-09-10', '2026-10-30', BREWLINE_CATALOG)[0].cells[0];
    expect(cell.rate).toBeNull();
    expect(cell.perInstall).toBeNull();
  });
});

describe('retention', () => {
  it('is Retained Users / installs, and 7d unknown while maturing', () => {
    const agg = aggregateBy([web()], () => 'k', BREWLINE_CATALOG).get('k')!;
    const r = retention(agg, '2026-09-21', '2026-09-23');
    expect(r[0]).toMatchObject({ period: '1d', retained: 1, mature: true });
    expect(r[0].rate).toMatchObject({ k: 1, n: 2 });
    expect(r[1]).toMatchObject({ period: '7d', retained: null, rate: null, mature: false });
  });
});

describe('breakdown', () => {
  it('splits website rows only, maps N/A to (none), and normalises utm_campaign', () => {
    const rows = [
      web(),
      web({ tracker_sub_campaign_name: 'Fall Launch', tracker_installs: 5 }),
      web({ tracker_sub_campaign_name: 'fall_launch', tracker_installs: 1 }),
      { source: 'Organic', tracker_sub_campaign_name: 'N/A', tracker_installs: 200 },
    ];
    const b = breakdown(rows, 'tracker_sub_campaign_name', BREWLINE_CATALOG);
    expect(b.map((x) => [x.value, x.agg.installs])).toEqual([
      ['fall_launch', 6],
      ['(none)', 2],
    ]);
  });

  it('keeps country codes as Singular writes them', () => {
    const b = breakdown([web({ country_field: 'CAN' }), web()], 'country_field', BREWLINE_CATALOG);
    expect(b.map((x) => x.value).sort()).toEqual(['CAN', 'USA']);
  });
});

describe('dailySeries', () => {
  it('zero-fills every day of the window and ignores non-website rows', () => {
    const d = dailySeries(
      [
        { start_date: '2026-09-18', source: 'WebSite (Custom)', tracker_clicks: 3, tracker_installs: 1 },
        { start_date: '2026-09-18', source: 'WebSite (Custom)', tracker_clicks: 2, tracker_installs: null },
        { start_date: '2026-09-18', source: 'Organic', tracker_installs: 40 },
      ],
      '2026-09-17',
      '2026-09-19',
    );
    expect(d).toEqual([
      { date: '2026-09-17', clicks: 0, installs: 0 },
      { date: '2026-09-18', clicks: 5, installs: 1 },
      { date: '2026-09-19', clicks: 0, installs: 0 },
    ]);
  });
});

describe('priorWindow + delta', () => {
  it('is the equal-length window just before, with link coverage', () => {
    expect(priorWindow('2026-09-17', '2026-09-21', DATES)).toMatchObject({ start: '2026-09-12', end: '2026-09-16', coverage: 'none' });
    expect(priorWindow('2026-09-20', '2026-09-23', DATES)).toMatchObject({ start: '2026-09-16', end: '2026-09-19', coverage: 'partial' });
    expect(priorWindow('2026-10-01', '2026-10-28', DATES)).toMatchObject({ start: '2026-09-03', end: '2026-09-30', coverage: 'partial' });
    expect(priorWindow('2026-11-01', '2026-11-07', DATES)).toEqual({ start: '2026-10-25', end: '2026-10-31', coverage: 'full', preServerAttribution: false });
  });

  it('flags a previous window with pre-server-attribution days even when the link was live throughout', () => {
    // Review finding: 09-18..09-23 was "full" coverage but undercounts, so the change is inflated.
    expect(priorWindow('2026-09-24', '2026-09-29', DATES)).toEqual({ start: '2026-09-18', end: '2026-09-23', coverage: 'full', preServerAttribution: true });
    expect(priorWindow('2026-09-30', '2026-10-05', DATES)).toMatchObject({ start: '2026-09-24', preServerAttribution: false });
  });

  it('crosses a month end and a DST change without drifting a day', () => {
    expect(priorWindow('2026-11-02', '2026-11-08', DATES)).toMatchObject({ start: '2026-10-26', end: '2026-11-01', coverage: 'full' });
  });

  it('change is null without a previous, or from 0', () => {
    expect(delta(10, null).change).toBeNull();
    expect(delta(10, 0).change).toBeNull();
    expect(delta(15, 10).change).toBeCloseTo(0.5);
  });
});

describe('landing pages', () => {
  it('canonicalises GA4 paths and GSC URLs to one key', () => {
    expect(canonicalPath('https://brewline.example/blog/x/?utm=1')).toBe('/blog/x');
    expect(canonicalPath('/blog/x/')).toBe('/blog/x');
    expect(canonicalPath('/')).toBe('/');
    expect(canonicalPath('https://brewline.example')).toBe('/');
    expect(canonicalPath('(not set)')).toBe('(not set)');
  });

  it('joins on path, orders by taps, and marks GSC unknown (null) when it did not run', () => {
    const ga = [
      { page: '/blog/a', sessions: 100, storeTaps: 2 },
      { page: '/', sessions: 300, storeTaps: 9 },
      { page: '/blog/a/', sessions: 20, storeTaps: 1 },
    ];
    const joined = joinLandingPages(ga, [{ page: 'https://brewline.example/blog/a', clicks: 40, impressions: 900 }]);
    expect(joined.map((p) => [p.path, p.sessions, p.storeTaps, p.gscClicks])).toEqual([
      ['/', 300, 9, 0],
      ['/blog/a', 120, 3, 40],
    ]);
    expect(joinLandingPages(ga, null)[0].gscClicks).toBeNull();
  });

  it('caps the tap rate at sessions (taps are events)', () => {
    expect(joinLandingPages([{ page: '/x', sessions: 2, storeTaps: 5 }], null)[0].tapRate).toMatchObject({ k: 2, n: 2 });
  });
});

describe('missingCohortColumns', () => {
  it('names a cohort id that no row carries, so a renamed metric fails instead of reading 0', () => {
    const rows = [web()];
    const missing = missingCohortColumns(rows, BREWLINE_CATALOG);
    expect(missing).toContain(EVENT_CATALOG.find((e) => e.key === 'reminder_set')!.id);
    expect(missing).not.toContain(EVENT_CATALOG.find((e) => e.key === 'registration')!.id);
  });
  it('says nothing about an empty result', () => {
    expect(missingCohortColumns([], BREWLINE_CATALOG)).toEqual([]);
  });
});

describe('runHealth', () => {
  const s = (source: string, state: 'ok' | 'skipped' | 'failed') => ({ source, state, ms: 0, rows: null });
  it('failed when a required source did not succeed, degraded when an optional one did not', () => {
    expect(runHealth([s('singular.cohorts', 'ok'), s('ga4.channels', 'ok')], ['singular.cohorts'])).toBe('ok');
    expect(runHealth([s('singular.cohorts', 'ok'), s('ga4.channels', 'skipped')], ['singular.cohorts'])).toBe('degraded');
    expect(runHealth([s('singular.cohorts', 'ok'), s('ga4.channels', 'failed')], ['singular.cohorts'])).toBe('degraded');
    expect(runHealth([s('singular.cohorts', 'failed')], ['singular.cohorts'])).toBe('failed');
  });

  it('a skip by design is not missing data (no previous window before the link existed)', () => {
    const benign = { ...s('singular.previous', 'skipped'), benign: true };
    expect(runHealth([s('singular.cohorts', 'ok'), benign], ['singular.cohorts'])).toBe('ok');
  });

  it('an unprocessed last day makes an otherwise complete run degraded, so latest.json is not replaced', () => {
    expect(runHealth([s('singular.cohorts', 'ok')], ['singular.cohorts'], { lastDayIncomplete: true })).toBe('degraded');
  });
});

describe('scrubDetail', () => {
  it('reduces absolute local paths to the file name', () => {
    expect(scrubDetail('Google credentials file not found: /Users/jo/dev/brewline/secrets/gsc-reader.json')).toBe(
      'Google credentials file not found: <path>/gsc-reader.json',
    );
    expect(scrubDetail('open /home/ci/work/key.json failed')).toBe('open <path>/key.json failed');
    expect(scrubDetail('GA4 truncated: 1200 sources')).toBe('GA4 truncated: 1200 sources');
  });
});

describe('sessionSources', () => {
  // Shapes from a GA4 90-day pull: the three rows that prompted this.
  const rows = [
    { source: 'patreon.com', page: '/refer/9JS08AWO', sessions: 23, engagedSessions: 19, storeTaps: 12 },
    { source: 'patreon.com', page: '/', sessions: 5, engagedSessions: 4, storeTaps: 1 },
    { source: 'bing', page: '/', sessions: 37, engagedSessions: 0, storeTaps: 0 },
    { source: 'chatgpt.com', page: '/', sessions: 18, engagedSessions: 13, storeTaps: 22 },
    { source: 'chatgpt.com', page: '/faq', sessions: 3, engagedSessions: 2, storeTaps: 2 },
    { source: 'facebook.com', page: '/', sessions: 6, engagedSessions: 3, storeTaps: 0 },
    { source: 'm.facebook.com', page: '/', sessions: 7, engagedSessions: 2, storeTaps: 0 },
  ];
  const newUsers = new Map([
    ['chatgpt.com', 14],
    ['bing', 26],
    ['facebook', 21],
  ]);
  const out = sessionSources(rows, newUsers);
  const by = (c: string) => out.find((r) => r.channel === c)!;

  it('flags a source that lands on a referral page, and names the code', () => {
    expect(by('patreon.com').flags).toEqual(['referral-link']);
    expect(by('patreon.com').referralCodes).toEqual(['9JS08AWO']);
    // No first-touch new users: every session is a later touch.
    expect(by('patreon.com').sessionsPerNewUser).toBeNull();
  });

  it('flags sessions with no engagement at all as bot-like', () => {
    expect(by('bing').flags).toEqual(['bot-like']);
  });

  it('computes return visits per new user on the same channel names as the funnel', () => {
    expect(by('chatgpt.com').sessionsPerNewUser).toBeCloseTo(21 / 14);
    expect(by('chatgpt.com').topLandingPages[0]).toEqual({ page: '/', sessions: 18 });
    expect(by('chatgpt.com').flags).toEqual([]);
    // facebook.com and m.facebook.com fold into one channel, like the first-user view.
    expect(by('facebook').sessions).toBe(13);
    expect(by('facebook').sources.sort()).toEqual(['facebook.com', 'm.facebook.com']);
  });

  it('reads sessions per new user as unknown without the first-user query', () => {
    expect(sessionSources(rows, null)[0].sessionsPerNewUser).toBeNull();
  });
});
