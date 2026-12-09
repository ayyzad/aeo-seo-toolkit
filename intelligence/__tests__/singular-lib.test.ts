import { describe, it, expect } from 'vitest';
import {
  channelFromGa4Source,
  cohortValue,
  splitSingularRows,
  ga4ByChannel,
  buildWebFunnel,
  clampStart,
  reconcileTaps,
  tapGapReading,
  windowError,
  TAP_CHECK_MIN_EVENTS,
} from '../singular-lib.js';
import { BREWLINE_CATALOG, REGISTRATION_METRIC } from './fixtures/brewline-attribution.js';

const WEBSITE_LINK_LIVE_FROM = '2026-09-17';
// The channel names a website would write into Singular's `pcn` for these referrer hosts. This is the
// contract HOST_CHANNELS must keep: if your site's own function changes how it names a channel, update
// both (and, in your own repo, import the site's function here instead of a table) so the funnel never
// silently splits one channel into two rows.
const SITE_CHANNEL: Record<string, string> = {
  'l.facebook.com': 'facebook',
  'm.facebook.com': 'facebook',
  'facebook.com': 'facebook',
  'l.instagram.com': 'instagram',
  'instagram.com': 'instagram',
  't.co': 'x',
  'x.com': 'x',
  'google.com': 'google',
  'google.co.uk': 'google',
  'reddit.com': 'reddit',
  'www.reddit.com': 'reddit',
  'youtube.com': 'youtube',
  'bing.com': 'bing',
  'duckduckgo.com': 'duckduckgo',
  'chatgpt.com': 'chatgpt.com',
  'news.ycombinator.com': 'news.ycombinator.com',
};
const siteChannel = (host: string) => SITE_CHANNEL[host];

describe('channelFromGa4Source', () => {
  it.each([
    'l.facebook.com',
    'm.facebook.com',
    'facebook.com',
    'l.instagram.com',
    'instagram.com',
    't.co',
    'x.com',
    'google.com',
    'google.co.uk',
    'reddit.com',
    'www.reddit.com',
    'youtube.com',
    'bing.com',
    'duckduckgo.com',
    'chatgpt.com',
    'news.ycombinator.com',
  ])('folds %s exactly as the website does', (host) => {
    expect(channelFromGa4Source(host)).toBe(siteChannel(host));
  });

  it('maps GA4 direct and not-set to direct, as the site does with no referrer', () => {
    expect(channelFromGa4Source('(direct)')).toBe('direct');
    expect(channelFromGa4Source('(not set)')).toBe('direct');
    expect(channelFromGa4Source('')).toBe('direct');
  });

  it('keeps GA4 bare search names and normalises utm sources like the site', () => {
    expect(channelFromGa4Source('google')).toBe('google');
    expect(channelFromGa4Source('bing')).toBe('bing');
    // A utm_source is folded to a lowercase token with underscores, the way the site writes it.
    expect(channelFromGa4Source('TikTok Ads')).toBe('tiktok_ads');
  });
});

describe('cohortValue', () => {
  it('reads the id_period shape', () => {
    expect(cohortValue({ [`${REGISTRATION_METRIC}_7d`]: 3 }, REGISTRATION_METRIC, '7d')).toBe(3);
  });
  it('reads a nested period object', () => {
    expect(cohortValue({ [REGISTRATION_METRIC]: { '7d': 2 } }, REGISTRATION_METRIC, '7d')).toBe(2);
  });
  it('reads null as "no value", not 0: Singular uses null for zero AND for not-computed-yet', () => {
    expect(cohortValue({ [`${REGISTRATION_METRIC}_7d`]: null }, REGISTRATION_METRIC, '7d')).toBeUndefined();
    expect(cohortValue({ [REGISTRATION_METRIC]: { '7d': null } }, REGISTRATION_METRIC, '7d')).toBeUndefined();
    expect(cohortValue({ tracker_installs: 4 }, REGISTRATION_METRIC, '7d')).toBeUndefined();
  });
});

describe('splitSingularRows', () => {
  // The real shape from the Singular dashboard, 2026-09-01 → 09-22.
  const rows = [
    { app: 'Brewline', source: 'Organic', tracker_campaign_name: 'Unattributed', tracker_clicks: null, tracker_installs: 256 },
    { app: 'Brewline', source: 'WebSite (Custom)', tracker_campaign_name: 'direct', tracker_clicks: 25, tracker_installs: 4, [REGISTRATION_METRIC]: { '7d': 1 } },
    { app: 'Brewline', source: 'WebSite (Custom)', tracker_campaign_name: 'google', tracker_clicks: 10, tracker_installs: null },
    { app: 'Brewline', source: 'WebSite (Custom)', tracker_campaign_name: 'Google', tracker_clicks: 2, tracker_installs: 1 },
  ];

  it('groups website rows by pcn, normalised, and keeps other sources apart', () => {
    const s = splitSingularRows(rows, BREWLINE_CATALOG);
    expect(s.website.find((w) => w.channel === 'google')).toMatchObject({ clicks: 12, installs: 1 });
    expect(s.website.find((w) => w.channel === 'direct')).toMatchObject({ clicks: 25, installs: 4, registrations: 1 });
    expect(s.otherInstalls).toBe(256);
    expect(s.otherSources).toEqual([{ source: 'Organic', installs: 256 }]);
  });

  it('reports registrations as null, not 0, when the cohort column never came back', () => {
    const s = splitSingularRows(rows, BREWLINE_CATALOG);
    expect(s.website.find((w) => w.channel === 'google')?.registrations).toBeNull();
  });

  it('throws when a requested metric column is missing, instead of reading as zero', () => {
    expect(() => splitSingularRows([{ source: 'WebSite (Custom)', tracker_campaign_name: 'google', custom_installs: 3 }])).toThrow(
      /no tracker_clicks, tracker_installs column/,
    );
  });

  it('accepts an empty result', () => {
    expect(splitSingularRows([])).toEqual({ website: [], otherInstalls: 0, otherSources: [] });
  });
});

describe('buildWebFunnel', () => {
  it('joins GA4 first-user sources to Singular channels', () => {
    const ga4 = ga4ByChannel([
      { source: 'google', newUsers: 300, storeTaps: 14 },
      { source: '(direct)', newUsers: 200, storeTaps: 20 },
      { source: 'l.facebook.com', newUsers: 20, storeTaps: 1 },
      { source: 'm.facebook.com', newUsers: 10, storeTaps: 1 },
    ]);
    const f = buildWebFunnel(ga4, [
      { channel: 'google', clicks: 12, installs: 1, registrations: null },
      { channel: 'direct', clicks: 25, installs: 4, registrations: 1 },
      { channel: 'landing_page_store', clicks: 5, installs: 0, registrations: 0 },
    ]);
    const fb = f.rows.find((r) => r.channel === 'facebook');
    expect(fb).toMatchObject({ newUsers: 30, storeTaps: 2, clicks: 0, inSingular: false });
    expect(fb?.gaSources.sort()).toEqual(['l.facebook.com', 'm.facebook.com']);
    expect(f.rows.find((r) => r.channel === 'landing_page_store')).toMatchObject({ inGa4: false, inSingular: true });
    expect(f.rows[0].channel).toBe('direct');
    expect(f.totals).toEqual({ newUsers: 530, storeTaps: 36, clicks: 42, installs: 5, registrations: 1 });
  });

  it('gives a zero-click channel a zero-n rate, not NaN', () => {
    const f = buildWebFunnel(ga4ByChannel([{ source: 'bing', newUsers: 5, storeTaps: 0 }]), []);
    expect(f.rows[0].installRate).toMatchObject({ n: 0, rate: 0 });
    expect(f.totals.registrations).toBeNull();
  });
});

describe('clampStart', () => {
  it('does not clamp when no go-live date is configured', () => {
    expect(clampStart('2020-01-01')).toEqual({ start: '2020-01-01', clamped: false });
  });
  it('never starts before the website link existed', () => {
    expect(clampStart('2026-08-01', WEBSITE_LINK_LIVE_FROM)).toEqual({ start: WEBSITE_LINK_LIVE_FROM, clamped: true });
    expect(clampStart('2026-09-20', WEBSITE_LINK_LIVE_FROM)).toEqual({ start: '2026-09-20', clamped: false });
  });
});

describe('reconcileTaps', () => {
  it('refuses to judge below the sample floor, on the LARGER side', () => {
    expect(reconcileTaps(0, TAP_CHECK_MIN_EVENTS - 1)).toBe('too-few');
    expect(reconcileTaps(TAP_CHECK_MIN_EVENTS - 1, 0)).toBe('too-few');
    expect(reconcileTaps(0, TAP_CHECK_MIN_EVENTS)).toBe('clicks-exceed-taps');
  });

  it('accepts a gap up to 20% of the larger count, both directions', () => {
    expect(reconcileTaps(100, 100)).toBe('agree');
    expect(reconcileTaps(80, 100)).toBe('agree'); // exactly 20%
    expect(reconcileTaps(100, 80)).toBe('agree');
  });

  it('flags past 20% and says which side is high', () => {
    expect(reconcileTaps(79, 100)).toBe('clicks-exceed-taps');
    expect(reconcileTaps(100, 79)).toBe('taps-exceed-clicks');
  });

  it('flags the prefetch shape: clicks many times the taps', () => {
    expect(reconcileTaps(12, 400)).toBe('clicks-exceed-taps');
  });
});

describe('tapGapReading', () => {
  it('reads the first-non-direct skew as expected, and the opposite direction as worth investigating', () => {
    expect(tapGapReading('direct', 'taps-exceed-clicks')).toBe('expected-skew');
    expect(tapGapReading('google', 'clicks-exceed-taps')).toBe('expected-skew');
    expect(tapGapReading('direct', 'clicks-exceed-taps')).toBe('investigate');
    expect(tapGapReading('google', 'taps-exceed-clicks')).toBe('investigate');
    expect(tapGapReading('google', 'agree')).toBeNull();
    expect(tapGapReading('google', 'too-few')).toBeNull();
  });
});

describe('known differences between pcn and GA4 (pinned so they stay visible)', () => {
  it('a click id beats the referrer on the site; GA4 sees the referrer', () => {
    // Site side: ?fbclid=abc from an Instagram referrer is written as `facebook`. GA4 reports the referrer.
    expect(channelFromGa4Source('l.instagram.com')).toBe('instagram');
  });
});

describe('buildWebFunnel without GA4', () => {
  it('reports GA4 columns as null (unknown), never 0, and skips the tap check', () => {
    const f = buildWebFunnel(null, [{ channel: 'direct', clicks: 25, installs: 4, registrations: 1 }]);
    expect(f.rows[0]).toMatchObject({ newUsers: null, storeTaps: null, userToInstall: null, tapCheck: 'no-ga4' });
    expect(f.rows[0].installRate).toMatchObject({ k: 4, n: 25 });
    expect(f.totals).toMatchObject({ newUsers: null, storeTaps: null, clicks: 25, installs: 4 });
  });

  it('distinguishes GA4-measured-nobody (0) from no GA4 (null)', () => {
    const f = buildWebFunnel([], [{ channel: 'google', clicks: 10, installs: 0, registrations: null }]);
    expect(f.rows[0]).toMatchObject({ newUsers: 0, storeTaps: 0, tapCheck: 'too-few' });
    expect(f.totals.newUsers).toBe(0);
  });
});

describe('windowError', () => {
  it('accepts a real ordered window', () => {
    expect(windowError('2026-09-17', '2026-09-22')).toBeNull();
    expect(windowError('2026-09-22', '2026-09-22')).toBeNull();
  });
  it('rejects a future end, which would zero-fill days that have not happened', () => {
    expect(windowError('2026-09-17', '2026-09-23', '2026-09-22')).toMatch(/in the future/);
    expect(windowError('2026-09-17', '2026-09-22', '2026-09-22')).toBeNull();
  });
  it('rejects a reversed window', () => {
    expect(windowError('2026-09-23', '2026-09-22')).toMatch(/after --end/);
  });
  it('rejects malformed and rolled-over dates (Date.parse accepts Feb 30)', () => {
    expect(windowError('2026-9-1', '2026-09-22')).toMatch(/--start/);
    expect(windowError('2026-02-30', '2026-03-05')).toMatch(/--start/);
    expect(windowError('2026-09-01', 'yesterday')).toMatch(/--end/);
  });
});
