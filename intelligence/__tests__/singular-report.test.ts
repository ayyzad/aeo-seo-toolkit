import { describe, it, expect } from 'vitest';
import { renderReport, type ReportInput } from '../singular-report.js';
import { buildWebFunnel, ga4ByChannel, splitSingularRows } from '../singular-lib.js';
import {
  activation,
  aggregateBy,
  breakdown,
  dailySeries,
  delta,
  joinLandingPages,
  priorWindow,
  resolveChannelRegistrations,
  retention,
  type RunManifest,
} from '../singular-analytics.js';
import { BREWLINE_CATALOG } from './fixtures/brewline-attribution.js';

// The dates a site with a known tracking history would set in SiteConfig.analytics.attribution.
const DATES = { websiteLinkLiveFrom: '2026-09-17', serverAttributionFrom: '2026-09-23', sdkLiveFrom: '2026-09-17', eventsTrackedFrom: '2026-09-08' };

const EVENT_CATALOG = BREWLINE_CATALOG.events;
const id = (key: string) => EVENT_CATALOG.find((e) => e.key === key)!.id;
const rows = [
  {
    source: 'WebSite (Custom)',
    tracker_campaign_name: 'direct',
    tracker_sub_campaign_name: 'N/A',
    country_field: 'USA',
    os: 'iOS',
    tracker_clicks: 24,
    tracker_installs: 4,
    [id('registration')]: { '1d': 1, '7d': 1, '30d': 1 },
  },
  { source: 'WebSite (Custom)', tracker_campaign_name: 'google', tracker_sub_campaign_name: 'N/A', country_field: 'USA', os: 'iOS', tracker_clicks: 5, tracker_installs: null },
  { source: 'Organic', tracker_campaign_name: 'Unattributed', tracker_installs: 233, [id('registration')]: { '1d': 18, '7d': 18, '30d': 18 } },
];

function input(over: { ga4?: boolean; today?: string; dailyClicks?: number[] } = {}): ReportInput {
  const end = '2026-09-21';
  const today = over.today ?? '2026-09-22';
  const split = splitSingularRows(rows, BREWLINE_CATALOG);
  const web = aggregateBy(rows.filter((r) => /website/i.test(r.source)), () => 'w', BREWLINE_CATALOG).get('w')!;
  const org = aggregateBy(rows.filter((r) => r.source === 'Organic'), () => 'o', BREWLINE_CATALOG).get('o')!;
  const ga4 = over.ga4
    ? ga4ByChannel([
        { source: '(direct)', newUsers: 400, storeTaps: 30 },
        { source: 'google', newUsers: 300, storeTaps: 4 },
      ])
    : null;
  const clicks = over.dailyClicks ?? [20, 9];
  const manifest: RunManifest = {
    runId: 'run-1',
    generatedAt: '2026-09-22T21:58:00.000Z',
    gitSha: 'abc1234',
    node: 'v22',
    command: 'npm run singular',
    args: {},
    window: { start: '2026-09-17', end, requestedStart: '2026-08-25', clamped: true, today },
    thresholds: { tapCheckMinEvents: 30 },
    sources: [
      { source: 'singular.cohorts', state: 'ok', ms: 1000, rows: 3, attempts: 5, reportIds: ['r1'] },
      over.ga4
        ? { source: 'ga4.channels', state: 'ok', ms: 10, rows: 2 }
        : { source: 'ga4.channels', state: 'failed', ms: 0, rows: null, detail: 'Google credentials file not found' },
    ],
    dataAvailability: { date: end, allAvailable: true, pending: [] },
    totalMs: 2000,
  };
  return {
    siteName: 'Brewline',
    keyEvent: 'app_store_button_tap',
    dates: DATES,
    manifest,
    health: over.ga4 ? 'ok' : 'degraded',
    gaps: over.ga4 ? [] : ['ga4.channels failed: Google credentials file not found'],
    funnel: buildWebFunnel(ga4, resolveChannelRegistrations(split.website, rows, end, today, BREWLINE_CATALOG)),
    split,
    gscClicks: over.ga4 ? 120 : null,
    activation: { website: activation(web, end, today, BREWLINE_CATALOG), organic: activation(org, end, today, BREWLINE_CATALOG) },
    retention: { website: retention(web, end, today), organic: retention(org, end, today) },
    websiteInstalls: web.installs,
    organicInstalls: org.installs,
    breakdowns: { campaign: breakdown(rows, 'tracker_sub_campaign_name', BREWLINE_CATALOG), country: breakdown(rows, 'country_field', BREWLINE_CATALOG), os: breakdown(rows, 'os', BREWLINE_CATALOG) },
    daily: dailySeries(
      clicks.map((c, n) => ({ start_date: `2026-09-${17 + n}`, source: 'WebSite (Custom)', tracker_clicks: c })),
      '2026-09-17',
      end,
    ),
    prior: { window: priorWindow('2026-09-17', end, DATES), clicks: delta(29, null), installs: delta(4, null) },
    landingPages: over.ga4 ? joinLandingPages([{ page: '/blog/a', sessions: 50, storeTaps: 6 }], [{ page: 'https://brewline.example/blog/a', clicks: 40, impressions: 800 }]) : null,
  };
}

describe('renderReport, no GA4 (the degraded run)', () => {
  const md = renderReport(input());

  it('says the run is degraded and which source failed, and prints GA4 columns as n/a, never 0', () => {
    expect(md).toContain('**Run health:** degraded');
    expect(md).toContain('ga4.channels failed: Google credentials file not found');
    expect(md).toMatch(/\| direct \| n\/a \| n\/a \| 24 \| 4 \|/);
    expect(md).not.toMatch(/\| direct \| 0 \| 0 \|/);
  });

  it('marks a maturing registration with * and an unreported maturing one with …', () => {
    expect(md).toMatch(/\| direct \| n\/a \| n\/a \| 24 \| 4 \| 1\* \|/);
    expect(md).toMatch(/\| google \| n\/a \| n\/a \| 5 \| 0 \| … \|/);
  });

  it('prints the clamp, the pre-server-attribution warning, and the run record', () => {
    expect(md).toContain('Start clamped to 2026-09-17 (asked for 2026-08-25)');
    expect(md).toContain('undercount');
    expect(md).toContain('| Run id | `run-1` |');
    expect(md).toContain('report r1');
  });

  it('omits the period-over-period table when the link did not exist before', () => {
    expect(md).toContain('link not yet live: no comparison');
    expect(md).not.toContain('| Link clicks | 29 | n/a |');
  });

  it('confirms the two Singular reports agree', () => {
    expect(md).toContain('channel total 29 vs daily-series total 29 — agree ✓');
  });
});

describe('renderReport, cross-check disagreement', () => {
  it('shouts when the daily series and the channel totals differ', () => {
    const md = renderReport(input({ dailyClicks: [20, 5] }));
    expect(md).toContain('DISAGREE');
  });
});

describe('renderReport, with GA4 and GSC', () => {
  const md = renderReport(input({ ga4: true }));

  it('fills the funnel and runs the tap check', () => {
    expect(md).toContain('**Run health:** ok');
    expect(md).toMatch(/\| direct \| 400 \| 30 \| 24 \| 4 \|/);
    expect(md).toMatch(/\| direct .*\| agree \|/);
    expect(md).toContain('120 search clicks (GSC)');
  });

  it('lists landing pages joined to GSC', () => {
    expect(md).toContain('| `/blog/a` | 40 | 800 | 50 | 6 |');
    expect(md).toContain('Top store-tap landing page:** `/blog/a`');
  });
});

describe('renderReport, mature cohorts', () => {
  it('drops the maturing marks once the periods have elapsed', () => {
    const md = renderReport(input({ today: '2026-10-30' }));
    expect(md).toMatch(/\| direct \| n\/a \| n\/a \| 24 \| 4 \| 1 \|/);
    expect(md).toMatch(/\| google \| n\/a \| n\/a \| 5 \| 0 \| 0 \|/);
  });
});

describe('renderReport, review findings', () => {
  it('labels the first-touch skew as expected and the opposite direction as investigate', () => {
    const base = input({ ga4: true });
    const rows = base.funnel.rows.map((r) =>
      r.channel === 'direct'
        ? { ...r, storeTaps: 60, clicks: 24, tapCheck: 'taps-exceed-clicks' as const, tapGap: 'expected-skew' as const }
        : { ...r, storeTaps: 2, clicks: 40, tapCheck: 'clicks-exceed-taps' as const, tapGap: 'expected-skew' as const },
    );
    const md = renderReport({ ...base, funnel: { ...base.funnel, rows } });
    expect(md).toContain('taps-exceed-clicks (expected skew)');
    expect(md).toContain('show the expected first-touch skew');
    expect(md).not.toContain('— investigate**');

    const odd = base.funnel.rows.map((r) =>
      r.channel === 'direct' ? { ...r, tapCheck: 'clicks-exceed-taps' as const, tapGap: 'investigate' as const } : r,
    );
    const md2 = renderReport({ ...base, funnel: { ...base.funnel, rows: odd } });
    expect(md2).toContain('**clicks-exceed-taps — investigate**');
    expect(md2).toContain('in a direction attribution does not explain');
  });

  it('warns that a previous window with pre-server-attribution days inflates the change', () => {
    const base = input();
    const md = renderReport({
      ...base,
      prior: {
        window: { start: '2026-09-18', end: '2026-09-23', coverage: 'full', preServerAttribution: true },
        clicks: delta(40, 20),
        installs: delta(6, 3),
      },
    });
    expect(md).toContain('link live throughout');
    expect(md).toContain('A rise against it is partly the attribution fix, not growth.');
    expect(md).toContain('part of any rise is the fix, not growth');
  });

  it('shows people-events as n/installs so a count above installs stays visible', () => {
    expect(renderReport(input())).toMatch(/\| Registered \| people \| 25\.0% \(1\/4\)\*/);
  });
});

describe('renderReport, new accounts vs installs', () => {
  it('counts new users by registrations, not by Organic installs', () => {
    const md = renderReport(input());
    expect(md).toContain('The website brought 1 of 19 new accounts (5.3%); Organic brought the other 18');
    expect(md).toContain('233 Organic installs produced 18 accounts');
    expect(md).toContain('Organic installs: **233**, of which 18 registered as new accounts');
    expect(md).not.toContain('of all tracked installs');
    expect(md).not.toContain('Registration within 7 days: website');
  });

  it('falls back to the install share, flagged, when a registration count is missing', () => {
    const base = input();
    const md = renderReport({ ...base, activation: { ...base.activation, organic: null } });
    expect(md).toContain('of all tracked installs');
    expect(md).toContain('not a share of new users');
  });
});

describe('renderReport, unprocessed last day', () => {
  it('warns that the last day undercounts when Singular has not finished it', () => {
    const base = input();
    const md = renderReport({
      ...base,
      manifest: { ...base.manifest, dataAvailability: { date: '2026-09-21', allAvailable: false, pending: ['Facebook'] } },
    });
    expect(md).toContain('Singular has not finished processing 2026-09-21 (Facebook)');
    expect(renderReport(base)).not.toContain('has not finished processing');
  });
});

describe('sessions by source', () => {
  it('prints the table and names referral links and bots in the findings', async () => {
    const { sessionSources } = await import('../singular-analytics.js');
    const md = renderReport({
      ...input({ ga4: true }),
      sessionSources: sessionSources(
        [
          { source: 'patreon.com', page: '/refer/9JS08AWO', sessions: 23, engagedSessions: 19, storeTaps: 12 },
          { source: 'bing', page: '/', sessions: 37, engagedSessions: 0, storeTaps: 0 },
        ],
        new Map([['bing', 26]]),
      ),
    });
    expect(md).toContain('# Sessions by source');
    expect(md).toMatch(/\| patreon\.com \| 23 \| 19 \|.*\| — \|.*referral-link \|/);
    expect(md).toContain('patreon.com sends people to a referral link** (`/refer/9JS08AWO`)');
    expect(md).toContain('**Not people:** bing (37 sessions, 0 engaged)');
  });

  it('leaves the section out for a snapshot from before session sources existed', () => {
    expect(renderReport(input({ ga4: true }))).not.toContain('# Sessions by source');
  });
});
