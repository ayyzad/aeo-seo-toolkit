import { describe, it, expect } from 'vitest';
import {
  DISCOVERY_COLUMNS,
  DOWNLOAD_COLUMNS,
  DETAILED_COLUMNS,
  bySource,
  byTerritory,
  dailyFirstTime,
  instancesForWindow,
  latestInstancePerDay,
  missingDays,
  parseTsv,
  readInstances,
  referrers,
  sourceLabel,
} from '../app-store-lib.js';
import { renderAppStoreReport, type AppStoreSeed } from '../app-store-report.js';

const tsv = (header: string[], rows: Array<Array<string | number>>) =>
  [header.join('\t'), ...rows.map((r) => r.join('\t'))].join('\n');

// Column order and casing as Apple documents them, plus columns we don't read.
const DL_HEADER = ['Date', 'App Name', 'App Apple Identifier', 'Download Type', 'App Version', 'Device', 'Platform Version', 'Source Type', 'Page Type', 'Pre-Order', 'Territory', 'Counts'];
const dl = (date: string, type: string, source: string, territory: string, counts: number) =>
  [date, 'Brewline', '1234567890', type, '2.8.0', 'iPhone', 'iOS 18.0', source, 'Product page', '', territory, counts];

const downloads = parseTsv(
  tsv(DL_HEADER, [
    dl('2026-09-25', 'First-time Download', 'App Store search', 'US', 12),
    dl('2026-09-25', 'First-time Download', 'App Store Search', 'CA', 3), // Apple's casing drifts
    dl('2026-09-25', 'Redownload', 'App Store search', 'US', 4),
    dl('2026-09-25', 'Auto-update', 'Unavailable', 'US', 400), // not a user
    dl('2026-09-26', 'First-time Download', 'Web referrer', 'US', 5),
    dl('2026-09-26', 'First-time Download', 'App referrer', 'US', 2),
    dl('2026-09-24', 'First-time Download', 'App Store search', 'US', 99), // before the window: late batch for an earlier day
  ]),
  DOWNLOAD_COLUMNS,
  'App Downloads Standard',
);

const DISC_HEADER = ['Date', 'App Name', 'App Apple Identifier', 'Event', 'Page Type', 'Source Type', 'Engagement Type', 'Device', 'Platform Version', 'Territory', 'Counts', 'Unique Counts'];
const disc = (date: string, event: string, page: string, source: string, counts: number, unique: number) =>
  [date, 'Brewline', '1234567890', event, page, source, '', 'iPhone', 'iOS 18.0', 'US', counts, unique];
const discovery = parseTsv(
  tsv(DISC_HEADER, [
    disc('2026-09-25', 'Impression', 'No page', 'App Store search', 900, 600),
    disc('2026-09-25', 'Page view', 'Product page', 'App Store search', 80, 60),
    disc('2026-09-25', 'Page view', 'App privacy', 'App Store search', 10, 10), // not the product page
    disc('2026-09-26', 'Page view', 'Product page', 'Web referrer', 30, 25),
  ]),
  DISCOVERY_COLUMNS,
  'App Store Discovery and Engagement Standard',
);

describe('parseTsv', () => {
  it('keys rows by header and names the missing columns', () => {
    expect(downloads[0]['Source Type']).toBe('App Store search');
    expect(() => parseTsv('Date\tCounts\n2026-09-25\t1', DOWNLOAD_COLUMNS, 'App Downloads Standard')).toThrow(
      /missing column\(s\) Download Type, Source Type, Territory — got Date, Counts/,
    );
  });
  it('returns nothing for an empty segment', () => {
    expect(parseTsv('', DOWNLOAD_COLUMNS, 'x')).toEqual([]);
  });
});

describe('bySource', () => {
  const rows = bySource(downloads, discovery, '2026-09-25', '2026-09-26');
  const search = rows.find((r) => r.source === 'App Store search')!;

  it('counts first-time downloads only, across casing variants, inside the window', () => {
    expect(search.firstTimeDownloads).toBe(15);
    expect(search.redownloads).toBe(4);
    expect(rows.find((r) => r.source === 'Unavailable')).toBeUndefined();
    expect(rows[0].source).toBe('App Store search');
  });

  it('uses unique product page views, not other page types, as the conversion denominator', () => {
    expect(search.impressions).toBe(600);
    expect(search.productPageViews).toBe(60);
    expect(search.pageConversion).toMatchObject({ k: 15, n: 60 });
    expect(search.impressionConversion).toMatchObject({ k: 15, n: 600 });
  });

  it('reports conversion as unknown, not zero, without the discovery report', () => {
    const r = bySource(downloads, null, '2026-09-25', '2026-09-26');
    expect(r[0].pageConversion).toBeNull();
  });
});

describe('window helpers', () => {
  it('names days with no rows as missing, never zero', () => {
    expect(missingDays(downloads, '2026-09-25', '2026-09-27')).toEqual(['2026-09-27']);
  });
  it('keeps instances processed from the first day to five days after the last', () => {
    const inst = ['2026-09-24', '2026-09-25', '2026-10-01', '2026-10-02'].map((processingDate) => ({ processingDate }));
    expect(instancesForWindow(inst, '2026-09-25', '2026-09-26').map((i) => i.processingDate)).toEqual(['2026-09-25', '2026-10-01']);
  });
  it('splits daily first-time downloads by source', () => {
    const d = dailyFirstTime(downloads, '2026-09-25', '2026-09-26');
    expect(d[0]).toEqual({ date: '2026-09-25', bySource: { 'App Store search': 15 }, total: 15 });
    expect(d[1].total).toBe(7);
  });
  it('ranks territories', () => {
    expect(byTerritory(downloads, '2026-09-25', '2026-09-26')).toEqual([
      { value: 'US', firstTimeDownloads: 19 },
      { value: 'CA', firstTimeDownloads: 3 },
    ]);
  });
  it('normalises source labels', () => {
    expect(sourceLabel('app store BROWSE')).toBe('App Store browse');
    expect(sourceLabel('Something new')).toBe('Something new');
  });
});

describe('latestInstancePerDay', () => {
  // Apple's ONGOING feed: the instance processed on day N carries days N-2 and N-1, so every day
  // but the newest arrives twice with the same counts.
  const ft = (date: string, source: string, counts: number) => dl(date, 'First-time Download', source, 'US', counts);
  const instance = (processingDate: string, rows: Array<Array<string | number>>) => ({
    processingDate,
    rows: parseTsv(tsv(DL_HEADER, rows), DOWNLOAD_COLUMNS, 'App Downloads Standard'),
  });
  const day1 = [ft('2026-09-23', 'App Store search', 7), ft('2026-09-23', 'Web referrer', 1)];
  const day2 = [ft('2026-09-24', 'App Store search', 5)];
  const day3 = [ft('2026-09-25', 'App Store search', 9), ft('2026-09-25', 'App referrer', 2)];
  const overlapping = [
    instance('2026-09-25', [...day1, ...day2]),
    instance('2026-09-26', [...day2, ...day3]),
    instance('2026-09-24', [...day1]), // out of order, as the API may list them
  ];

  it('reads every day once from overlapping instances', () => {
    const { rows, repeatedDays, conflictingDays } = latestInstancePerDay(overlapping);
    const total = bySource(rows, null, '2026-09-23', '2026-09-25').reduce((a, r) => a + r.firstTimeDownloads, 0);
    expect(total).toBe(7 + 1 + 5 + 9 + 2);
    expect(dailyFirstTime(rows, '2026-09-23', '2026-09-25').map((d) => d.total)).toEqual([8, 5, 11]);
    expect(repeatedDays).toEqual(['2026-09-23', '2026-09-24']);
    expect(conflictingDays).toEqual([]);
  });

  it("keeps the latest instance's rows for a day the deliveries disagree on, and names it as restated", () => {
    const restated = [ft('2026-09-24', 'App Store search', 6), ft('2026-09-24', 'Web referrer', 1)];
    const { rows, conflictingDays } = latestInstancePerDay([
      instance('2026-09-25', [...day1, ...day2]),
      instance('2026-09-26', [...restated, ...day3]),
    ]);
    expect(dailyFirstTime(rows, '2026-09-24', '2026-09-24')[0].bySource).toEqual({ 'App Store search': 6, 'Web referrer': 1 });
    expect(conflictingDays).toEqual(['2026-09-24']);
  });

  it('reads a day once when two instances share a processing date', () => {
    const { rows } = latestInstancePerDay([instance('2026-09-25', day2), instance('2026-09-25', day2)]);
    expect(rows).toHaveLength(1);
  });

  it('passes a single instance (the --snapshot history run) through unchanged', () => {
    const one = instance('2026-09-22', [...day1, ...day2, ...day3]);
    const { rows, repeatedDays } = latestInstancePerDay([one]);
    expect(rows).toEqual(one.rows);
    expect(repeatedDays).toEqual([]);
  });

  it('keeps a day that only one instance carries, whatever its processing date', () => {
    const { rows } = latestInstancePerDay([instance('2026-09-26', [...day2, ...day3]), instance('2026-09-27', [...day3, ...day1])]);
    expect(dailyFirstTime(rows, '2026-09-23', '2026-09-25').map((d) => d.total)).toEqual([8, 5, 11]);
  });

  it('reads a correction delivered days later as the whole day, never added to the first delivery', () => {
    // Apple: a correction is a new record set for the date; use the latest, don't merge.
    const corrected = [ft('2026-09-23', 'App Store search', 8), ft('2026-09-23', 'Web referrer', 1)];
    const { rows, conflictingDays } = latestInstancePerDay([
      instance('2026-09-25', [...day1, ...day2]),
      instance('2026-09-28', [...day3, ...corrected]),
    ]);
    expect(dailyFirstTime(rows, '2026-09-23', '2026-09-23')[0].total).toBe(9);
    expect(conflictingDays).toEqual(['2026-09-23']);
  });
});

describe('readInstances', () => {
  const text = (rows: Array<Array<string | number>>) => tsv(DL_HEADER, rows);
  const ft = (date: string, source: string, counts: number) => dl(date, 'First-time Download', source, 'US', counts);

  it("parses an instance's segments together, so a day split across them is one delivery", () => {
    const { rows, repeatedDays, conflictingDays } = readInstances(
      [{ processingDate: '2026-09-25', texts: [text([ft('2026-09-24', 'App Store search', 5)]), text([ft('2026-09-24', 'Web referrer', 2)])] }],
      DOWNLOAD_COLUMNS,
      'App Downloads Standard',
      { start: '2026-09-24', end: '2026-09-24' },
    );
    expect(dailyFirstTime(rows, '2026-09-24', '2026-09-24')[0].total).toBe(7);
    expect(repeatedDays).toEqual([]);
    expect(conflictingDays).toEqual([]);
  });

  it('reads overlapping instances once each day, from the raw report text', () => {
    const { rows, repeatedDays } = readInstances(
      [
        { processingDate: '2026-09-25', texts: [text([ft('2026-09-23', 'App Store search', 7), ft('2026-09-24', 'App Store search', 5)])] },
        { processingDate: '2026-09-26', texts: [text([ft('2026-09-24', 'App Store search', 5), ft('2026-09-25', 'App Store search', 9)])] },
      ],
      DOWNLOAD_COLUMNS,
      'App Downloads Standard',
      { start: '2026-09-23', end: '2026-09-25' },
    );
    expect(bySource(rows, null, '2026-09-23', '2026-09-25')[0].firstTimeDownloads).toBe(21);
    expect(repeatedDays).toEqual(['2026-09-24']);
  });

  it('counts repeated and restated days inside the window only', () => {
    // The window is 23-24 Sep. An earlier instance restates 22 Sep, and instances fetched after the
    // window also carry 25 Sep, restated by the next one. Neither day is in the totals.
    const { repeatedDays, conflictingDays } = readInstances(
      [
        { processingDate: '2026-09-23', texts: [text([ft('2026-09-22', 'App Store search', 4)])] },
        { processingDate: '2026-09-24', texts: [text([ft('2026-09-22', 'App Store search', 6)])] },
        { processingDate: '2026-09-25', texts: [text([ft('2026-09-23', 'App Store search', 7), ft('2026-09-24', 'App Store search', 5)])] },
        { processingDate: '2026-09-26', texts: [text([ft('2026-09-24', 'App Store search', 5), ft('2026-09-25', 'App Store search', 9)])] },
        { processingDate: '2026-09-27', texts: [text([ft('2026-09-25', 'App Store search', 11), ft('2026-09-26', 'App Store search', 3)])] },
      ],
      DOWNLOAD_COLUMNS,
      'App Downloads Standard',
      { start: '2026-09-23', end: '2026-09-24' },
    );
    expect(repeatedDays).toEqual(['2026-09-24']);
    expect(conflictingDays).toEqual([]);
  });
});

describe('referrers', () => {
  it('names the websites and apps behind referred first-time downloads', () => {
    const detailed = parseTsv(
      tsv(['Date', 'Download Type', 'Source Type', 'Source Info', 'Counts'], [
        ['2026-09-26', 'First-time Download', 'Web referrer', 'brewline.example', 3],
        ['2026-09-26', 'First-time Download', 'Web referrer', 'reddit.com', 1],
        ['2026-09-26', 'First-time Download', 'App referrer', 'com.burbn.instagram', 2],
        ['2026-09-26', 'First-time Download', 'App Store search', '', 9],
      ]),
      DETAILED_COLUMNS,
      'App Downloads Detailed',
    );
    expect(referrers(detailed, '2026-09-25', '2026-09-26')).toEqual([
      { source: 'Web referrer', referrer: 'brewline.example', firstTimeDownloads: 3 },
      { source: 'App referrer', referrer: 'com.burbn.instagram', firstTimeDownloads: 2 },
      { source: 'Web referrer', referrer: 'reddit.com', firstTimeDownloads: 1 },
    ]);
  });
});

describe('renderAppStoreReport', () => {
  it('prints missing days as … and states the caveats', () => {
    const sources = bySource(downloads, discovery, '2026-09-25', '2026-09-27');
    const seed: AppStoreSeed = {
      siteName: 'Brewline',
      app: { appId: '1234567890', name: 'Brewline', bundleId: 'com.brewline.app' },
      manifest: {
        runId: 'r',
        generatedAt: '2026-09-30T10:00:00.000Z',
        gitSha: 'abc',
        command: 'npm run app-store',
        window: { start: '2026-09-25', end: '2026-09-27', today: '2026-09-30' },
        reports: [{ name: 'App Downloads Standard', state: 'ok', instances: 3, rows: 7 }],
        totalMs: 1000,
      },
      health: 'degraded',
      gaps: ['No downloads data yet for 1 day(s): 2026-09-27.'],
      missingDays: ['2026-09-27'],
      sources,
      totals: { firstTimeDownloads: 22, redownloads: 4, impressions: 600, productPageViews: 85 },
      territories: [],
      referrers: null,
      daily: dailyFirstTime(downloads, '2026-09-25', '2026-09-27'),
    };
    const md = renderAppStoreReport(seed);
    expect(md).toContain('**22 first-time downloads**');
    expect(md).toContain('App Store search brings 68.2% of them');
    expect(md).toMatch(/\| 2026-09-27 \| … \|/);
    expect(md).toContain('No search terms');
  });
});
