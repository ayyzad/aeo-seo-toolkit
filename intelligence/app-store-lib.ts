/**
 * App Store Connect analytics → where organic installs come from inside the
 * App Store. Pure functions: TSV in, aggregates out (the command does the I/O).
 *
 * Why this exists: an attribution tool such as Singular files nearly all installs under one
 * "Organic" bucket. Apple knows which part of the store they came from — App Store
 * search, browse, a web referrer, another app — and that is the split the
 * organic-growth levers map onto (ASO keywords, featuring, the website and
 * other sites, in-app referrals/shares).
 *
 * Reports read (names as the API lists them):
 *   App Downloads Standard                      Download Type × Source Type × Territory, Counts
 *   App Downloads Detailed                      + Source Info (the referring app / website) — privacy-thresholded
 *   App Store Discovery and Engagement Standard Event (Impression / Page view / Tap) × Source Type, Unique Counts
 *
 * What it does NOT have: search terms. The Analytics Reports API does not
 * expose them (only the App Store Connect UI and Apple Search Ads do).
 *
 * Counting rules:
 *   - "Installs" here means First-time downloads: one per Apple ID, ever. A
 *     redownload is a returning user, an update is not a user at all.
 *   - Rows are filtered on their own Date column, never the instance's
 *     processing date: an instance can carry late batches for earlier days.
 *   - Unique Counts are unique per row (day × source × device × …); summing
 *     them over a window over-counts people who came back on another day, so
 *     conversion rates here are a floor, and labelled so.
 */

import { proportion, type Proportion } from '../shared/seo/proportion.js';

export const REPORTS = {
  downloads: 'App Downloads Standard',
  downloadsDetailed: 'App Downloads Detailed',
  discovery: 'App Store Discovery and Engagement Standard',
} as const;

export type Row = Record<string, string>;

/** Header-keyed rows; throws when a column the aggregation needs is missing, naming what arrived. */
export function parseTsv(text: string, required: readonly string[], report: string): Row[] {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.length > 0);
  if (!lines.length) return [];
  const header = lines[0].split('\t').map((h) => h.trim());
  const missing = required.filter((c) => !header.includes(c));
  if (missing.length) {
    throw new Error(`${report}: missing column(s) ${missing.join(', ')} — got ${header.join(', ')}`);
  }
  return lines.slice(1).map((l) => {
    const cells = l.split('\t');
    const row: Row = {};
    header.forEach((h, i) => (row[h] = (cells[i] ?? '').trim()));
    return row;
  });
}

export const DOWNLOAD_COLUMNS = ['Date', 'Download Type', 'Source Type', 'Territory', 'Counts'] as const;
export const DETAILED_COLUMNS = ['Date', 'Download Type', 'Source Type', 'Source Info', 'Counts'] as const;
export const DISCOVERY_COLUMNS = ['Date', 'Event', 'Page Type', 'Source Type', 'Counts', 'Unique Counts'] as const;

const norm = (s: string) => s.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
const n = (s: string | undefined) => {
  const v = Number(String(s ?? '').replace(/,/g, ''));
  return Number.isFinite(v) ? v : 0;
};
const inWindow = (r: Row, start: string, end: string) => r.Date >= start && r.Date <= end;

const isFirstTime = (r: Row) => norm(r['Download Type']).startsWith('first time');
const isRedownload = (r: Row) => norm(r['Download Type']) === 'redownload';

/** Apple's source types, in the order the report prints them. */
export const SOURCE_ORDER = [
  'App Store search',
  'App Store browse',
  'Web referrer',
  'App referrer',
  'App Clip',
  'Notification',
  'Institutional purchase',
  'Unavailable',
];

/** Normalise Apple's casing drift ("App Store Search" / "App Store search") onto SOURCE_ORDER. */
export function sourceLabel(raw: string): string {
  const k = norm(raw);
  return SOURCE_ORDER.find((s) => norm(s) === k) ?? raw.trim();
}

export interface SourceRow {
  source: string;
  firstTimeDownloads: number;
  redownloads: number;
  /** Unique-per-row impressions summed over the window (a ceiling on people). */
  impressions: number;
  productPageViews: number;
  /** First-time downloads ÷ impressions. Null without the discovery report. */
  impressionConversion: Proportion | null;
  /** First-time downloads ÷ product page views. Null without the discovery report. */
  pageConversion: Proportion | null;
}

export function bySource(downloads: Row[], discovery: Row[] | null, start: string, end: string): SourceRow[] {
  const acc = new Map<string, { ft: number; re: number; imp: number; ppv: number }>();
  const get = (s: string) => {
    const k = sourceLabel(s);
    if (!acc.has(k)) acc.set(k, { ft: 0, re: 0, imp: 0, ppv: 0 });
    return acc.get(k)!;
  };
  for (const r of downloads) {
    if (!inWindow(r, start, end)) continue;
    if (isFirstTime(r)) get(r['Source Type']).ft += n(r.Counts);
    else if (isRedownload(r)) get(r['Source Type']).re += n(r.Counts);
  }
  for (const r of discovery ?? []) {
    if (!inWindow(r, start, end)) continue;
    const ev = norm(r.Event);
    if (ev === 'impression') get(r['Source Type']).imp += n(r['Unique Counts']);
    else if (ev === 'page view' && norm(r['Page Type']) === 'product page') get(r['Source Type']).ppv += n(r['Unique Counts']);
  }
  const rank = (s: string) => {
    const i = SOURCE_ORDER.indexOf(s);
    return i < 0 ? SOURCE_ORDER.length : i;
  };
  return [...acc.entries()]
    .map(([source, a]) => ({
      source,
      firstTimeDownloads: a.ft,
      redownloads: a.re,
      impressions: a.imp,
      productPageViews: a.ppv,
      impressionConversion: discovery ? proportion(Math.min(a.ft, a.imp), a.imp) : null,
      pageConversion: discovery ? proportion(Math.min(a.ft, a.ppv), a.ppv) : null,
    }))
    .sort((a, b) => b.firstTimeDownloads - a.firstTimeDownloads || rank(a.source) - rank(b.source));
}

export interface CountRow {
  value: string;
  firstTimeDownloads: number;
}

export function byTerritory(downloads: Row[], start: string, end: string, top = 10): CountRow[] {
  const m = new Map<string, number>();
  for (const r of downloads) {
    if (!inWindow(r, start, end) || !isFirstTime(r)) continue;
    m.set(r.Territory, (m.get(r.Territory) ?? 0) + n(r.Counts));
  }
  return [...m.entries()]
    .map(([value, firstTimeDownloads]) => ({ value, firstTimeDownloads }))
    .sort((a, b) => b.firstTimeDownloads - a.firstTimeDownloads)
    .slice(0, top);
}

/**
 * Which websites and apps send first-time downloads (the Detailed report's
 * Source Info). Apple suppresses small cells here for privacy, so the rows sum
 * to less than the Standard report's referrer total — the gap is reported.
 */
export function referrers(detailed: Row[], start: string, end: string): Array<{ source: string; referrer: string; firstTimeDownloads: number }> {
  const m = new Map<string, { source: string; referrer: string; firstTimeDownloads: number }>();
  for (const r of detailed) {
    if (!inWindow(r, start, end) || !isFirstTime(r)) continue;
    const source = sourceLabel(r['Source Type']);
    if (source !== 'Web referrer' && source !== 'App referrer') continue;
    const referrer = r['Source Info'] || '(not given)';
    const k = `${source}\u0000${referrer}`;
    const cur = m.get(k) ?? { source, referrer, firstTimeDownloads: 0 };
    cur.firstTimeDownloads += n(r.Counts);
    m.set(k, cur);
  }
  return [...m.values()].sort((a, b) => b.firstTimeDownloads - a.firstTimeDownloads);
}

export function dailyFirstTime(downloads: Row[], start: string, end: string): Array<{ date: string; bySource: Record<string, number>; total: number }> {
  const days = new Map<string, Record<string, number>>();
  for (const d of eachDay(start, end)) days.set(d, {});
  for (const r of downloads) {
    if (!inWindow(r, start, end) || !isFirstTime(r)) continue;
    const day = days.get(r.Date)!;
    const s = sourceLabel(r['Source Type']);
    day[s] = (day[s] ?? 0) + n(r.Counts);
  }
  return [...days.entries()].map(([date, bySource]) => ({
    date,
    bySource,
    total: Object.values(bySource).reduce((a, b) => a + b, 0),
  }));
}

export function eachDay(start: string, end: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${end}T00:00:00Z`); t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/**
 * Days in the window the downloads report has no row for at all. Apple says
 * downloads are complete within two days; a missing day is "not delivered
 * yet", never "zero downloads", and makes the run degraded.
 */
export function missingDays(downloads: Row[], start: string, end: string): string[] {
  const seen = new Set(downloads.map((r) => r.Date));
  return eachDay(start, end).filter((d) => !seen.has(d));
}

/** One instance's rows, with the day Apple processed it. */
export interface InstanceRows {
  processingDate: string;
  rows: Row[];
}

/**
 * Each day's rows taken from ONE instance: the latest one that carries that day.
 *
 * ONGOING daily instances overlap. Every day arrives in two consecutive instances, so
 * concatenating the instances of a window counts every day but the newest twice. Apple's rule
 * (Analytics Reports, "Data completeness and corrections") is to use the latest instance and not
 * merge records: a day's first delivery is full but not complete, and a later instance, including
 * a correction, replaces that day's record set. So latest-wins is the documented reading, and two
 * deliveries of a day differing is normal. `conflictingDays` lists those days as information only
 * (how much Apple restated), never as a gap. A ONE_TIME_SNAPSHOT is a single instance and passes
 * through unchanged. Instances with the same processing date: the later one in the list wins, so a
 * day is still read once.
 */
export function latestInstancePerDay(instances: readonly InstanceRows[]): {
  rows: Row[];
  repeatedDays: string[];
  conflictingDays: string[];
} {
  const order = instances
    .map((inst, i) => ({ inst, i }))
    .sort((a, b) => a.inst.processingDate.localeCompare(b.inst.processingDate) || a.i - b.i);
  const owner = new Map<string, number>();
  const seen = new Map<string, string[]>();
  for (const { inst, i } of order) {
    const days = new Map<string, Row[]>();
    for (const r of inst.rows) days.set(r.Date, [...(days.get(r.Date) ?? []), r]);
    for (const [day, rows] of days) {
      owner.set(day, i);
      const key = rows.map((r) => JSON.stringify(Object.entries(r).sort())).sort().join('\n');
      seen.set(day, [...(seen.get(day) ?? []), key]);
    }
  }
  const rows: Row[] = [];
  for (const { inst, i } of order) for (const r of inst.rows) if (owner.get(r.Date) === i) rows.push(r);
  const repeated = [...seen.entries()].filter(([, keys]) => keys.length > 1);
  return {
    rows,
    repeatedDays: repeated.map(([day]) => day).sort(),
    conflictingDays: repeated.filter(([, keys]) => new Set(keys).size > 1).map(([day]) => day).sort(),
  };
}

/**
 * One report's rows from its downloaded instances: every segment of an instance parsed together
 * (segments split one delivery, they do not repeat it), then each day read once. The window
 * instances also carry days past its end (they are fetched up to 5 days later); the repeated and
 * restated day lists count only days inside [start, end], the days the totals are made of.
 */
export function readInstances(
  instances: ReadonlyArray<{ processingDate: string; texts: readonly string[] }>,
  required: readonly string[],
  report: string,
  window: { start: string; end: string },
): ReturnType<typeof latestInstancePerDay> {
  const read = latestInstancePerDay(
    instances.map((inst) => ({
      processingDate: inst.processingDate,
      rows: inst.texts.flatMap((text) => parseTsv(text, required, report)),
    })),
  );
  const isWindowDay = (day: string) => day >= window.start && day <= window.end;
  return {
    rows: read.rows,
    repeatedDays: read.repeatedDays.filter(isWindowDay),
    conflictingDays: read.conflictingDays.filter(isWindowDay),
  };
}

/** Instances worth downloading for a window: processed on or after its first day, up to 5 days after its last (late batches). */
export function instancesForWindow<T extends { processingDate: string }>(instances: T[], start: string, end: string): T[] {
  const last = new Date(Date.parse(`${end}T00:00:00Z`) + 5 * 86_400_000).toISOString().slice(0, 10);
  return instances.filter((i) => i.processingDate >= start && i.processingDate <= last);
}
