/**
 * Everything past the channel join: what installs went on to do (activation at
 * 1/7/30 days, retention), how the website's installs compare with organic,
 * breakdowns by utm_campaign / country / OS, the daily series, period over
 * period, and which landing pages produce store taps.
 *
 * Two rules this module holds, because both bite the first time real data is read:
 *
 *  1. UNITS. Some events are sent once per user (typically by your backend, deduplicated);
 *     others are app SDK events sent on every occurrence. A once-per-user event is reported as a
 *     share of installs, an every-occurrence event as events per install, and the two are never
 *     put on one axis (an Organic cohort can show 1,300 "started" events for 250 installs).
 *  2. MATURITY. A 7-day cohort value for a window that ended 3 days ago is not
 *     a 7-day value. Singular returns the partial number without saying so, so
 *     every period is checked against the window end and marked `maturing`.
 *
 * Which events exist is YOUR Singular account's business: the ids are opaque hex strings
 * (Singular → Events), so they come from SiteConfig.analytics.attribution.events, never from code.
 */

import { proportion, type Proportion } from '../shared/seo/proportion.js';
import type { SingularRow } from '../shared/lib/singular.js';
import {
  channelFromGa4Source,
  normaliseToken,
  resolveCohort as resolved,
  NO_ATTRIBUTION_LIMITS,
  type AttributionDates,
  type SingularChannelRow,
} from './singular-lib.js';

export const COHORT_PERIODS = ['1d', '7d', '30d'] as const;

export type CohortPeriod = (typeof COHORT_PERIODS)[number];

export type EventUnit = 'users' | 'events';

export interface EventDef {
  key: string;
  /** Singular's opaque cohort metric id (Singular → Events). */
  id: string;
  label: string;
  unit: EventUnit;
  /** Who sends it, for the report footnote. Decides the unit. */
  sender?: string;
}

/**
 * The cohort events a site wants in the activation table. Order = funnel order. The event with key
 * `registration` is the new-user event: registrations are what count new accounts (never installs).
 * `retainedUsersId` is Singular's "Retained Users" cohort metric, if you want the retention table.
 */
export interface CohortCatalog {
  events: EventDef[];
  retainedUsersId?: string;
}

/** No catalog configured: the channel funnel still runs, the activation and retention tables are skipped. */
export const EMPTY_CATALOG: CohortCatalog = { events: [] };

export const RETENTION_RATE_ID = 'retention_rate';

export function cohortMetricIds(catalog: CohortCatalog): string[] {
  return [...catalog.events.map((e) => e.id), ...(catalog.retainedUsersId ? [catalog.retainedUsersId, RETENTION_RATE_ID] : [])];
}

export const BREAKDOWN_DIMENSIONS = ['tracker_sub_campaign_name', 'country_field', 'os'] as const;
export type BreakdownDimension = (typeof BREAKDOWN_DIMENSIONS)[number];

/**
 * Per period: a number, or null when no row carried a value. Singular writes
 * `null` both for zero and for "not computed yet" (an organic 7d retention cell can read
 * null for hundreds of installs), so null is UNKNOWN here, and only
 * becomes 0 once the period is mature (see resolved()).
 */
export type PeriodValues = Record<CohortPeriod, number | null>;

export interface Agg {
  clicks: number;
  installs: number;
  reengagements: number;
  /** By EventDef.key, plus `retained`. */
  cohorts: Record<string, PeriodValues>;
}

const num = (v: unknown): number => {
  if (v == null || v === '') return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

function emptyPeriods(): PeriodValues {
  return { '1d': null, '7d': null, '30d': null };
}

function emptyAgg(catalog: CohortCatalog = EMPTY_CATALOG): Agg {
  const cohorts: Record<string, PeriodValues> = {};
  for (const e of catalog.events) cohorts[e.key] = emptyPeriods();
  cohorts.retained = emptyPeriods();
  return { clicks: 0, installs: 0, reengagements: 0, cohorts };
}

/** Add one row's `{ "<id>": { "7d": n } }` into a PeriodValues. null + null stays null; null + 3 is 3. */
function addPeriods(into: PeriodValues, raw: unknown): void {
  if (!raw || typeof raw !== 'object') return;
  for (const p of COHORT_PERIODS) {
    const v = (raw as Record<string, unknown>)[p];
    if (v === undefined || v === null || v === '') continue;
    into[p] = (into[p] ?? 0) + num(v);
  }
}

function addRow(agg: Agg, r: SingularRow, catalog: CohortCatalog): void {
  agg.clicks += num(r.tracker_clicks);
  agg.installs += num(r.tracker_installs);
  agg.reengagements += num(r.tracker_reengagements);
  for (const e of catalog.events) addPeriods(agg.cohorts[e.key], r[e.id]);
  if (catalog.retainedUsersId) addPeriods(agg.cohorts.retained, r[catalog.retainedUsersId]);
}

/**
 * Cohort ids no row carries at all. With rows present, a missing id means
 * Singular dropped or renamed the metric, and every mature period would
 * otherwise read as a confident 0. The caller fails the run on it.
 */
export function missingCohortColumns(rows: SingularRow[], catalog: CohortCatalog): string[] {
  if (rows.length === 0) return [];
  const ids = [...catalog.events.map((e) => e.id), ...(catalog.retainedUsersId ? [catalog.retainedUsersId] : [])];
  return ids.filter((id) => !rows.some((r) => id in r));
}

export function isWebsiteSource(source: unknown): boolean {
  return /website/i.test(String(source ?? ''));
}

/** Aggregate rows by any key. Rows the key maps to undefined are dropped. */
export function aggregateBy(
  rows: SingularRow[],
  key: (r: SingularRow) => string | undefined,
  catalog: CohortCatalog = EMPTY_CATALOG,
): Map<string, Agg> {
  const out = new Map<string, Agg>();
  for (const r of rows) {
    const k = key(r);
    if (k === undefined) continue;
    const agg = out.get(k) ?? emptyAgg(catalog);
    addRow(agg, r, catalog);
    out.set(k, agg);
  }
  return out;
}

export function sumAggs(aggs: Iterable<Agg>, catalog: CohortCatalog = EMPTY_CATALOG): Agg {
  const total = emptyAgg(catalog);
  for (const a of aggs) {
    total.clicks += a.clicks;
    total.installs += a.installs;
    total.reengagements += a.reengagements;
    for (const [k, pv] of Object.entries(a.cohorts)) addPeriods((total.cohorts[k] ??= emptyPeriods()), pv);
  }
  return total;
}

/**
 * Is a cohort period complete for every install in the window? An install on
 * the last day needs the full period to elapse, plus a day for Singular to
 * finish processing it.
 */
export function periodMature(windowEnd: string, period: CohortPeriod, today: string): boolean {
  const days = Number(period.replace('d', ''));
  const ready = new Date(`${windowEnd}T00:00:00Z`);
  ready.setUTCDate(ready.getUTCDate() + days + 1);
  return today >= ready.toISOString().slice(0, 10);
}

export interface ActivationCell {
  period: CohortPeriod;
  value: number | null;
  /** null = unknown (maturing and nothing reported yet), never a disguised 0. */
  rate: Proportion | null;
  /** events-events: value / installs. */
  perInstall: number | null;
  mature: boolean;
}

export interface ActivationRow {
  event: EventDef;
  cells: ActivationCell[];
}

/**
 * New accounts in a cohort: "Registered" within 7 days, read from a saved
 * activation block. This, not installs, is the new-user count (see
 * SINGULAR_SDK_LIVE_FROM). null when the block or the value is missing.
 */
export function registeredWithin7d(rows: ActivationRow[] | null | undefined): { value: number; mature: boolean } | null {
  const cell = rows?.find((r) => r.event.key === 'registration')?.cells.find((c) => c.period === '7d');
  return cell && cell.value !== null ? { value: cell.value, mature: cell.mature } : null;
}

export function activation(agg: Agg, windowEnd: string, today: string, catalog: CohortCatalog): ActivationRow[] {
  return catalog.events.map((event) => ({
    event,
    cells: COHORT_PERIODS.map((period) => {
      const mature = periodMature(windowEnd, period, today);
      const value = resolved(agg.cohorts[event.key]?.[period] ?? null, mature);
      if (value === null || agg.installs === 0) return { period, value, rate: null, perInstall: null, mature };
      return event.unit === 'users'
        ? { period, value, rate: proportion(value, agg.installs), perInstall: null, mature }
        : { period, value, rate: null, perInstall: value / agg.installs, mature };
    }),
  }));
}

export interface RetentionCell {
  period: CohortPeriod;
  retained: number | null;
  rate: Proportion | null;
  mature: boolean;
}

/** Retention from Retained Users / installs, so it aggregates correctly (Singular's own rate cannot be summed). */
export function retention(agg: Agg, windowEnd: string, today: string): RetentionCell[] {
  return COHORT_PERIODS.map((period) => {
    const mature = periodMature(windowEnd, period, today);
    const retained = resolved(agg.cohorts.retained[period], mature);
    return {
      period,
      retained,
      rate: retained === null || agg.installs === 0 ? null : proportion(retained, agg.installs),
      mature,
    };
  });
}

/**
 * The channel table's "Registered (7d)" under the same maturity rule as every
 * other cohort number: an unreported value is 0 once the 7 days have elapsed,
 * unknown (null) before.
 */
export function resolveChannelRegistrations(
  channels: SingularChannelRow[],
  rows: SingularRow[],
  windowEnd: string,
  today: string,
  catalog: CohortCatalog = EMPTY_CATALOG,
): SingularChannelRow[] {
  // No registration event configured: registrations are unknown, never 0.
  if (!catalog.events.some((e) => e.key === 'registration')) return channels.map((c) => ({ ...c, registrations: null }));
  const mature = periodMature(windowEnd, '7d', today);
  const byChannel = aggregateBy(
    rows.filter((r) => isWebsiteSource(r.source)),
    (r) => normaliseToken(String(r.tracker_campaign_name ?? '')) ?? 'unknown',
    catalog,
  );
  return channels.map((c) => ({
    ...c,
    registrations: resolved(byChannel.get(c.channel)?.cohorts.registration?.['7d'] ?? null, mature),
  }));
}

export interface BreakdownRow {
  value: string;
  agg: Agg;
}

/** Website rows only, split by one extra dimension. Singular writes `N/A` for an unset one. */
export function breakdown(rows: SingularRow[], dim: BreakdownDimension, catalog: CohortCatalog = EMPTY_CATALOG): BreakdownRow[] {
  const byValue = aggregateBy(
    rows.filter((r) => isWebsiteSource(r.source)),
    (r) => {
      const raw = String(r[dim] ?? '').trim();
      if (!raw || raw.toUpperCase() === 'N/A') return '(none)';
      return dim === 'tracker_sub_campaign_name' ? (normaliseToken(raw) ?? '(none)') : raw;
    },
    catalog,
  );
  return [...byValue.entries()]
    .map(([value, agg]) => ({ value, agg }))
    .sort((a, b) => b.agg.installs - a.agg.installs || b.agg.clicks - a.agg.clicks);
}

export interface DailyPoint {
  date: string;
  clicks: number;
  installs: number;
}

/** Every day in the window, zero-filled, website only. A missing day is a real 0 once Singular has the day. */
export function dailySeries(rows: SingularRow[], start: string, end: string): DailyPoint[] {
  const byDay = new Map<string, DailyPoint>();
  for (const r of rows) {
    if (!isWebsiteSource(r.source)) continue;
    const date = String(r.start_date ?? '').slice(0, 10);
    if (!date) continue;
    const cur = byDay.get(date) ?? { date, clicks: 0, installs: 0 };
    cur.clicks += num(r.tracker_clicks);
    cur.installs += num(r.tracker_installs);
    byDay.set(date, cur);
  }
  const out: DailyPoint[] = [];
  for (const d = new Date(`${start}T00:00:00Z`); d.toISOString().slice(0, 10) <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const date = d.toISOString().slice(0, 10);
    out.push(byDay.get(date) ?? { date, clicks: 0, installs: 0 });
  }
  return out;
}

export interface PriorWindow {
  start: string;
  end: string;
  /** 'none': the link did not exist in any of it; 'partial': it existed for part of it. */
  coverage: 'full' | 'partial' | 'none';
  /**
   * Some of it predates server-side attribution, when clicks and installs
   * undercount. A "+40%" against such a window is partly the fix, not growth.
   */
  preServerAttribution: boolean;
}

/** The equal-length window immediately before, and how much of it the link existed for. */
export function priorWindow(start: string, end: string, dates: Pick<AttributionDates, 'websiteLinkLiveFrom' | 'serverAttributionFrom'> = NO_ATTRIBUTION_LIMITS): PriorWindow {
  const s = new Date(`${start}T00:00:00Z`);
  const e = new Date(`${end}T00:00:00Z`);
  const days = Math.round((e.getTime() - s.getTime()) / 86_400_000) + 1;
  const pe = new Date(s);
  pe.setUTCDate(pe.getUTCDate() - 1);
  const ps = new Date(pe);
  ps.setUTCDate(ps.getUTCDate() - (days - 1));
  const pStart = ps.toISOString().slice(0, 10);
  const pEnd = pe.toISOString().slice(0, 10);
  const live = dates.websiteLinkLiveFrom;
  const coverage = pEnd < live ? 'none' : pStart < live ? 'partial' : 'full';
  return { start: pStart, end: pEnd, coverage, preServerAttribution: pStart < dates.serverAttributionFrom };
}

export interface Delta {
  current: number;
  previous: number | null;
  /** (current - previous) / previous; null when there is no previous or it is 0. */
  change: number | null;
}

export function delta(current: number, previous: number | null): Delta {
  return { current, previous, change: previous ? (current - previous) / previous : null };
}

// ── Landing pages: GA4 sessions/taps joined to Search Console by path ─────

/** `/blog/x/` and `https://brewline.example/blog/x?y` → `/blog/x`. `(not set)` stays itself. */
export function canonicalPath(pageOrUrl: string): string {
  const raw = pageOrUrl.trim();
  if (!raw || raw.startsWith('(')) return raw || '(not set)';
  let path = raw;
  try {
    path = new URL(raw, 'https://placeholder.invalid').pathname;
  } catch {
    /* keep raw */
  }
  path = path.replace(/\/+$/, '');
  return path === '' ? '/' : path;
}

export interface LandingPageRow {
  path: string;
  sessions: number;
  /** Primary key event count on sessions that landed here. Events, so a ceiling on converting sessions. */
  storeTaps: number;
  tapRate: Proportion;
  gscClicks: number | null;
  gscImpressions: number | null;
}

export function joinLandingPages(
  ga4: Array<{ page: string; sessions: number; storeTaps: number }>,
  gsc: Array<{ page: string; clicks: number; impressions: number }> | null,
): LandingPageRow[] {
  const ga = new Map<string, { sessions: number; storeTaps: number }>();
  for (const r of ga4) {
    const p = canonicalPath(r.page);
    const cur = ga.get(p) ?? { sessions: 0, storeTaps: 0 };
    cur.sessions += r.sessions;
    cur.storeTaps += r.storeTaps;
    ga.set(p, cur);
  }
  const sc = new Map<string, { clicks: number; impressions: number }>();
  for (const r of gsc ?? []) {
    const p = canonicalPath(r.page);
    const cur = sc.get(p) ?? { clicks: 0, impressions: 0 };
    cur.clicks += r.clicks;
    cur.impressions += r.impressions;
    sc.set(p, cur);
  }
  return [...ga.entries()]
    .map(([path, g]) => ({
      path,
      sessions: g.sessions,
      storeTaps: g.storeTaps,
      tapRate: proportion(Math.min(g.storeTaps, g.sessions), g.sessions),
      gscClicks: gsc ? (sc.get(path)?.clicks ?? 0) : null,
      gscImpressions: gsc ? (sc.get(path)?.impressions ?? 0) : null,
    }))
    .sort((a, b) => b.storeTaps - a.storeTaps || b.sessions - a.sessions);
}

// ── Run manifest: what ran, against what, and how each source went ───────

export type SourceState = 'ok' | 'skipped' | 'failed';

export interface SourceRun {
  source: string;
  state: SourceState;
  ms: number;
  rows: number | null;
  /** Why skipped/failed; never contains a credential or a local path. */
  detail?: string;
  /** A skip by design (e.g. no previous window to compare): not missing data. */
  benign?: boolean;
  /** Singular report ids / HTTP attempts, for tracing a number back to its request. */
  reportIds?: string[];
  attempts?: number;
}

export interface RunManifest {
  runId: string;
  generatedAt: string;
  gitSha: string | null;
  node: string;
  command: string;
  args: Record<string, unknown>;
  window: { start: string; end: string; requestedStart: string; clamped: boolean; today: string };
  thresholds: Record<string, number | string>;
  sources: SourceRun[];
  /** Singular's own "is the last day processed" answer. */
  dataAvailability: { date: string; allAvailable: boolean | null; pending: string[] } | null;
  totalMs: number;
}

/**
 * Overall health. `ok` means COMPLETE: every wanted source answered and the
 * last day is fully processed, which is the bar for replacing latest.json.
 * failed: a required source did not succeed. degraded: an optional source
 * failed or was unavailable, or Singular has not finished the last day.
 * A skip by design (benign) is neither.
 */
export function runHealth(
  sources: SourceRun[],
  required: string[],
  opts: { lastDayIncomplete?: boolean } = {},
): 'ok' | 'degraded' | 'failed' {
  if (sources.some((s) => required.includes(s.source) && s.state !== 'ok')) return 'failed';
  const missing = sources.some((s) => s.state === 'failed' || (s.state === 'skipped' && !s.benign));
  return missing || opts.lastDayIncomplete ? 'degraded' : 'ok';
}

/** Error text for the report and snapshot: absolute local paths become their file name. */
export function scrubDetail(text: string): string {
  return text.replace(/(?:\/(?:Users|home|private|var|tmp)|[A-Za-z]:\\Users)[^\s:'"]*[\/\\]([^\s:'"\/\\]+)/g, '<path>/$1');
}

// ── Sessions by session source: return visits, referrers, bots ───────────

/**
 * A channel with at least this many sessions and not one engaged session is
 * not people: crawlers and link checkers that GA4 files under a search engine
 * or a referrer (18 sessions, 0 engaged, 0 s from a "search engine").
 */
export const BOT_LIKE_MIN_SESSIONS = 10;

export type SessionSourceFlag = 'bot-like' | 'referral-link';

export interface SessionSourceRow {
  channel: string;
  sessions: number;
  engagedSessions: number;
  engagementRate: Proportion;
  /** Primary key event (store button) on sessions from this source. Events, not people. */
  storeTaps: number;
  /**
   * Sessions ÷ GA4 new users credited to the same channel by FIRST-user
   * source. Above 1 = people coming back, or a second touch from people who
   * first arrived another way; null when the channel brought no new users
   * (every session was a return visit or a later touch).
   */
  sessionsPerNewUser: number | null;
  topLandingPages: Array<{ page: string; sessions: number }>;
  /** Codes from /refer/<code> landing pages: someone is sharing their referral link on this source. */
  referralCodes: string[];
  flags: SessionSourceFlag[];
  sources: string[];
}

export function sessionSources(
  rows: Array<{ source: string; page: string; sessions: number; engagedSessions: number; storeTaps: number }>,
  newUsersByChannel: Map<string, number> | null,
): SessionSourceRow[] {
  const acc = new Map<string, { sessions: number; engaged: number; taps: number; pages: Map<string, number>; sources: Set<string> }>();
  for (const r of rows) {
    const channel = channelFromGa4Source(r.source);
    const cur = acc.get(channel) ?? { sessions: 0, engaged: 0, taps: 0, pages: new Map(), sources: new Set() };
    cur.sessions += r.sessions;
    cur.engaged += r.engagedSessions;
    cur.taps += r.storeTaps;
    const page = canonicalPath(r.page || '(not set)');
    cur.pages.set(page, (cur.pages.get(page) ?? 0) + r.sessions);
    cur.sources.add(r.source);
    acc.set(channel, cur);
  }
  return [...acc.entries()]
    .map(([channel, a]) => {
      const pages = [...a.pages.entries()].map(([page, sessions]) => ({ page, sessions })).sort((x, y) => y.sessions - x.sessions);
      const referral = pages.filter((p) => p.page.startsWith('/refer/'));
      const referralSessions = referral.reduce((t, p) => t + p.sessions, 0);
      const flags: SessionSourceFlag[] = [];
      if (a.sessions >= BOT_LIKE_MIN_SESSIONS && a.engaged === 0) flags.push('bot-like');
      if (a.sessions > 0 && referralSessions / a.sessions >= 0.5) flags.push('referral-link');
      const nu = newUsersByChannel?.get(channel) ?? 0;
      return {
        channel,
        sessions: a.sessions,
        engagedSessions: a.engaged,
        engagementRate: proportion(Math.min(a.engaged, a.sessions), a.sessions),
        storeTaps: a.taps,
        sessionsPerNewUser: newUsersByChannel && nu > 0 ? a.sessions / nu : null,
        topLandingPages: pages.slice(0, 3),
        referralCodes: [...new Set(referral.map((p) => p.page.slice('/refer/'.length).toUpperCase()).filter(Boolean))],
        flags,
        sources: [...a.sources],
      };
    })
    .sort((x, y) => y.sessions - x.sessions);
}
