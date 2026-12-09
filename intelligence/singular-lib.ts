/**
 * Website → install funnel: GA4 (who landed, who tapped the store button)
 * joined to Singular (who followed the link, installed, registered), per
 * inbound channel. Search Console rides along on the google row. OPTIONAL: nothing here runs
 * unless SINGULAR_API_KEY is set (see docs/sources/conversion-connectors.md).
 *
 * The join key is the channel your website writes into Singular's `pcn` (a first-touch channel
 * name set where the visitor first lands: referrer host, utm_source or click id, folded to one name).
 * Two things make that join easy to get wrong, and this module exists to hold them:
 *
 *  1. `pcn` is a 30-day FIRST TOUCH. GA4's default `sessionSource` is per
 *     session, so a Google reader who comes back direct and taps is `(direct)`
 *     in GA4 and `google` in Singular. The GA4 side is grouped by
 *     `firstUserSource`, the closest GA4 has, never `sessionSource`.
 *  2. GA4 reports the raw source (`l.facebook.com`, `t.co`, `(direct)`); the
 *     website folds those into one channel name. `channelFromGa4Source` applies
 *     the same fold: keep HOST_CHANNELS below in step with your site's own function,
 *     ideally pinned to it by a test.
 *
 * What the join CANNOT make equal, so the report explains it instead of
 * calling it an error (see tapGapReading):
 *  - `pcn` is the first NON-DIRECT touch when the website never records a direct
 *    first touch, so a visitor who first came direct and later from Google is `google`
 *    in Singular but `(direct)` in GA4's firstUserSource. That skews one way: direct has
 *    taps above clicks, other channels clicks above taps.
 *  - A site that ranks a paid click id above the referrer (`fbclid` → facebook) disagrees with
 *    GA4, which reports the referrer: Instagram traffic carrying `fbclid` is `facebook` in
 *    Singular and `instagram` in GA4.
 *  - `pcn` expires after 30 days; firstUserSource never does.
 */

import { proportion, type Proportion } from '../shared/seo/proportion.js';
import type { SingularRow } from '../shared/lib/singular.js';
import type { CohortCatalog } from './singular-analytics.js';

/**
 * Dates that bound what the numbers can mean. All optional: the defaults say "no known limit", and a
 * site that had a tracking gap sets them in SiteConfig.analytics.attribution.
 */
export interface AttributionDates {
  /** The website link went live; before this no website click exists, so a window is clamped to it. */
  websiteLinkLiveFrom: string;
  /**
   * First full day of server-side channel attribution. Before it the link may have been attached
   * client-side, so a tap before the script ran skipped Singular: clicks undercount.
   */
  serverAttributionFrom: string;
  /**
   * The app release that shipped the Singular SDK, when set. Singular counts a device's first launch of an
   * SDK build as an install, so every existing user who updated after this date, and every reinstall,
   * is an "install", nearly always under Organic. Count new users with the registration cohort, never installs.
   */
  sdkLiveFrom: string | null;
  /** First day the backend's once-per-user events were recorded: "first X" means first since then. */
  eventsTrackedFrom: string | null;
}

export const NO_ATTRIBUTION_LIMITS: AttributionDates = {
  websiteLinkLiveFrom: '1970-01-01',
  serverAttributionFrom: '1970-01-01',
  sdkLiveFrom: null,
  eventsTrackedFrom: null,
};
/** Defaults used when a caller passes nothing. */
export const WEBSITE_LINK_LIVE_FROM = NO_ATTRIBUTION_LIMITS.websiteLinkLiveFrom;
export const SERVER_ATTRIBUTION_FROM = NO_ATTRIBUTION_LIMITS.serverAttributionFrom;

export const REGISTRATION_PERIOD = '7d';

/** The cohort metric id of the registration event, when the catalog has one. */
export function registrationMetricId(catalog: CohortCatalog | undefined): string | undefined {
  return catalog?.events.find((e) => e.key === 'registration')?.id;
}

export const SINGULAR_DIMENSIONS = [
  'app',
  'source',
  'tracker_campaign_name',
  'tracker_sub_campaign_name',
  'country_field',
  'os',
];
export const SINGULAR_METRICS = ['tracker_clicks', 'tracker_installs', 'tracker_reengagements'];

/** Columns the channel join cannot do without; a missing one throws rather than reading as 0. */
const REQUIRED_METRICS = ['tracker_clicks', 'tracker_installs'];

/** Mirrors the website's own token normaliser (the one that builds the `pcn` value). */
export function normaliseToken(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const v = value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_.-]/g, '');
  return v.length > 0 ? v.slice(0, 80) : undefined;
}

/** Mirrors the website's referrer-host → channel table. Keep the two in step. */
const HOST_CHANNELS: Array<[RegExp, string]> = [
  [/(^|\.)facebook\.com$|(^|\.)fb\.com$/, 'facebook'],
  [/(^|\.)instagram\.com$/, 'instagram'],
  [/(^|\.)tiktok\.com$/, 'tiktok'],
  [/^t\.co$|(^|\.)x\.com$|(^|\.)twitter\.com$/, 'x'],
  [/(^|\.)google\.(com|co\.[a-z]{2}|[a-z]{2})$/, 'google'],
  [/(^|\.)bing\.com$/, 'bing'],
  [/(^|\.)duckduckgo\.com$/, 'duckduckgo'],
  [/(^|\.)reddit\.com$/, 'reddit'],
  [/(^|\.)youtube\.com$|^youtu\.be$/, 'youtube'],
];

/**
 * GA4 `firstUserSource` → the channel name the website would have written.
 * GA4 already names search engines bare (`google`, `bing`) and utm sources
 * verbatim; referrals arrive as hosts.
 */
export function channelFromGa4Source(source: string): string {
  const raw = source.trim().toLowerCase();
  if (!raw || raw === '(direct)' || raw === '(not set)' || raw === '(none)') return 'direct';
  const host = raw.replace(/^(www|m|l|lm)\./, '');
  for (const [re, name] of HOST_CHANNELS) if (re.test(host)) return name;
  return normaliseToken(host) ?? 'direct';
}

const num = (v: unknown): number => {
  if (v == null || v === '') return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Singular returns a cohort metric NESTED under its id, keyed by period:
 * `{ "<metric id>": { "7d": 1 } }` (as returned by the Reporting API). The flat
 * `<id>_7d` spellings are kept as a fallback in case the export changes.
 *
 * `undefined` = no value. Singular writes `null` both for zero and for "not
 * computed yet", so a null is NOT read as 0 here; the caller decides, from the
 * cohort's maturity, whether an absent value is a zero (resolveCohort).
 */
export function cohortValue(row: SingularRow, metricId: string, period: string): number | undefined {
  const pick = (v: unknown) => (v === null || v === undefined || v === '' ? undefined : num(v));
  const bare = period.replace(/d$/, '');
  for (const key of [`${metricId}_${period}`, `${metricId}_${bare}`, `${metricId}__${period}`]) {
    if (key in row) return pick(row[key]);
  }
  const nested = row[metricId];
  if (nested && typeof nested === 'object') return pick((nested as Record<string, unknown>)[period]);
  if (metricId in row) return pick(row[metricId]);
  return undefined;
}

/** A missing cohort value on a mature period is a real zero; on a maturing one it is unknown. */
export function resolveCohort(value: number | null, mature: boolean): number | null {
  return value === null ? (mature ? 0 : null) : value;
}

export interface SingularChannelRow {
  channel: string;
  clicks: number;
  installs: number;
  /** Null when no row reported a value; resolve against maturity before display. */
  registrations: number | null;
}

export interface SingularSplit {
  website: SingularChannelRow[];
  /** Installs from every non-website source, for "what share is the site". */
  otherInstalls: number;
  otherSources: Array<{ source: string; installs: number }>;
}

/**
 * Split Singular rows into website channels (by `pcn`) and everything else.
 * A requested metric missing from the rows throws: an absent column must not
 * read as "the website produced nothing".
 */
export function splitSingularRows(rows: SingularRow[], catalog?: CohortCatalog): SingularSplit {
  const registrationId = registrationMetricId(catalog);
  if (rows.length > 0) {
    const missing = REQUIRED_METRICS.filter((m) => !rows.some((r) => m in r));
    if (missing.length) {
      throw new Error(
        `Singular rows have no ${missing.join(', ')} column. Keys seen: ${Object.keys(rows[0]).join(', ')}`,
      );
    }
  }
  const web = new Map<string, SingularChannelRow>();
  const other = new Map<string, number>();
  for (const r of rows) {
    const source = String(r.source ?? '');
    if (/website/i.test(source)) {
      const channel = normaliseToken(String(r.tracker_campaign_name ?? '')) ?? 'unknown';
      const cur = web.get(channel) ?? { channel, clicks: 0, installs: 0, registrations: null };
      cur.clicks += num(r.tracker_clicks);
      cur.installs += num(r.tracker_installs);
      const reg = registrationId ? cohortValue(r, registrationId, REGISTRATION_PERIOD) : undefined;
      if (reg !== undefined) cur.registrations = (cur.registrations ?? 0) + reg;
      web.set(channel, cur);
    } else {
      other.set(source || 'unknown', (other.get(source || 'unknown') ?? 0) + num(r.tracker_installs));
    }
  }
  const otherSources = [...other.entries()]
    .map(([source, installs]) => ({ source, installs }))
    .sort((a, b) => b.installs - a.installs);
  return {
    website: [...web.values()],
    otherInstalls: otherSources.reduce((s, o) => s + o.installs, 0),
    otherSources,
  };
}

export interface Ga4ChannelRow {
  channel: string;
  newUsers: number;
  /** Primary key event count (the store button). Events, not users. */
  storeTaps: number;
  /** The raw GA4 sources folded into this channel, for a surprising row. */
  sources: string[];
}

export function ga4ByChannel(rows: Array<{ source: string; newUsers: number; storeTaps: number }>): Ga4ChannelRow[] {
  const out = new Map<string, Ga4ChannelRow>();
  for (const r of rows) {
    const channel = channelFromGa4Source(r.source);
    const cur = out.get(channel) ?? { channel, newUsers: 0, storeTaps: 0, sources: [] };
    cur.newUsers += r.newUsers;
    cur.storeTaps += r.storeTaps;
    if (!cur.sources.includes(r.source)) cur.sources.push(r.source);
    out.set(channel, cur);
  }
  return [...out.values()];
}

export type TapCheck = 'agree' | 'clicks-exceed-taps' | 'taps-exceed-clicks' | 'too-few' | 'no-ga4';

/**
 * Below this many events on the larger side, a ratio is noise. Same floor the
 * engine uses before judging a paid campaign (paid-lib `too-early`).
 */
export const TAP_CHECK_MIN_EVENTS = 30;
/**
 * Accepted disagreement between the two counters, as a share of the larger.
 * Ad-ops insertion orders reconcile above 10% between two click counters; a
 * browser tag (GA4, loses consent refusals and blockers) against a server-side
 * redirect count (Singular) routinely runs 10-20% apart, so the top of that
 * band is the flag line, not the bottom.
 */
export const TAP_CHECK_TOLERANCE = 0.2;

/**
 * Do GA4 store taps and Singular link clicks describe the same people?
 *
 * They count the same gesture from two ends: GA4 fires on the tap, Singular
 * counts the redirect through `/go`. They should roughly agree per channel.
 *
 *  - clicks-exceed-taps: something follows `/go` without a human tap. This is
 *    what the next/link prefetch bug would have looked like (every scroll past
 *    a link = a Singular click), and also what bots look like.
 *  - taps-exceed-clicks: taps that never reach Singular. A CTA not routed
 *    through `/go`, an in-app WebView dropping the redirect, or an ad blocker
 *    killing the redirect but not gtag (rarer: blockers usually kill gtag).
 *
 * GA4 loses some taps to consent/blockers, so small gaps are normal. The
 * thresholds decide when a gap is worth a line in the report.
 */
export function reconcileTaps(storeTaps: number, clicks: number): TapCheck {
  const larger = Math.max(storeTaps, clicks);
  if (larger < TAP_CHECK_MIN_EVENTS) return 'too-few';
  const gap = Math.abs(storeTaps - clicks) / larger;
  if (gap <= TAP_CHECK_TOLERANCE) return 'agree';
  return clicks > storeTaps ? 'clicks-exceed-taps' : 'taps-exceed-clicks';
}

/**
 * How to read a flagged gap. The first-non-direct rule above moves credit OUT
 * of direct and INTO other channels, so a gap in exactly that direction is the
 * expected attribution skew; a gap the other way is not explained by it and
 * is worth investigating (prefetch/bots, a CTA not through `/go`, a WebView).
 */
export type TapGapReading = 'expected-skew' | 'investigate' | null;

export function tapGapReading(channel: string, check: TapCheck): TapGapReading {
  if (check !== 'clicks-exceed-taps' && check !== 'taps-exceed-clicks') return null;
  const skewDirection = channel === 'direct' ? 'taps-exceed-clicks' : 'clicks-exceed-taps';
  return check === skewDirection ? 'expected-skew' : 'investigate';
}

export interface FunnelRow {
  channel: string;
  inGa4: boolean;
  inSingular: boolean;
  /** Null when the run had no GA4 (the Singular half still stands). */
  newUsers: number | null;
  storeTaps: number | null;
  clicks: number;
  installs: number;
  registrations: number | null;
  /** installs / clicks */
  installRate: Proportion;
  /** installs / new users: the number that says whether a channel is worth writing for. Null without GA4. */
  userToInstall: Proportion | null;
  tapCheck: TapCheck;
  tapGap: TapGapReading;
  gaSources: string[];
}

export interface WebFunnel {
  rows: FunnelRow[];
  totals: {
    newUsers: number | null;
    storeTaps: number | null;
    clicks: number;
    installs: number;
    registrations: number | null;
  };
}

/**
 * `ga4 = null` means GA4 was not available for this run: the GA4 columns are
 * null (unknown), never 0 (measured nothing). A channel GA4 did measure but
 * saw no one from is a real 0.
 */
export function buildWebFunnel(ga4: Ga4ChannelRow[] | null, singular: SingularChannelRow[]): WebFunnel {
  const gaRows = ga4 ?? [];
  const channels = new Set([...gaRows.map((g) => g.channel), ...singular.map((s) => s.channel)]);
  const rows: FunnelRow[] = [...channels].map((channel) => {
    const g = gaRows.find((x) => x.channel === channel);
    const s = singular.find((x) => x.channel === channel);
    const newUsers = ga4 ? (g?.newUsers ?? 0) : null;
    const storeTaps = ga4 ? (g?.storeTaps ?? 0) : null;
    const clicks = s?.clicks ?? 0;
    const installs = s?.installs ?? 0;
    return {
      channel,
      inGa4: Boolean(g),
      inSingular: Boolean(s),
      newUsers,
      storeTaps,
      clicks,
      installs,
      registrations: s?.registrations ?? null,
      installRate: proportion(installs, clicks),
      userToInstall: newUsers === null ? null : proportion(installs, newUsers),
      tapCheck: storeTaps === null ? 'no-ga4' : reconcileTaps(storeTaps, clicks),
      tapGap: storeTaps === null ? null : tapGapReading(channel, reconcileTaps(storeTaps, clicks)),
      gaSources: g?.sources ?? [],
    };
  });
  rows.sort((a, b) => b.installs - a.installs || b.clicks - a.clicks || (b.newUsers ?? 0) - (a.newUsers ?? 0));
  const sum = (f: (r: FunnelRow) => number) => rows.reduce((t, r) => t + f(r), 0);
  const regs = rows.filter((r) => r.registrations !== null);
  return {
    rows,
    totals: {
      newUsers: ga4 ? sum((r) => r.newUsers ?? 0) : null,
      storeTaps: ga4 ? sum((r) => r.storeTaps ?? 0) : null,
      clicks: sum((r) => r.clicks),
      installs: sum((r) => r.installs),
      registrations: regs.length ? regs.reduce((t, r) => t + (r.registrations ?? 0), 0) : null,
    },
  };
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Validate a --start/--end pair; returns an error message or null. `today` rejects a future end. */
export function windowError(start: string, end: string, today?: string): string | null {
  for (const [name, v] of [['start', start], ['end', end]] as const) {
    // Round-trip, because Date.parse accepts 2026-02-30 and rolls it into March.
    const ok = ISO_DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
    if (!ok) return `--${name} must be a real YYYY-MM-DD date, got "${v}"`;
  }
  if (start > end) return `--start ${start} is after --end ${end}`;
  // Future days would be zero-filled and read as real zeros.
  if (today && end > today) return `--end ${end} is in the future (today is ${today} UTC)`;
  return null;
}

/** Clamp a requested start so the report never claims a window the link did not exist in. */
export function clampStart(start: string, linkLiveFrom: string = WEBSITE_LINK_LIVE_FROM): { start: string; clamped: boolean } {
  return start < linkLiveFrom ? { start: linkLiveFrom, clamped: true } : { start, clamped: false };
}
