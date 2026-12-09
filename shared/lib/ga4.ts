/**
 * Google Analytics 4 Data API (analyticsdata v1beta).
 * Post-click context to complement GSC (which stops at the SERP click).
 */

import { google } from 'googleapis';
import { optional } from '../config.js';
import { getGoogleAuth } from './google-auth.js';
import { pageIdFromUrlOrPath } from '../seo/ids.js';

export function isGa4Configured(propertyId?: string): boolean {
  const raw = propertyId ?? optional('GA4_PROPERTY_ID', '');
  return !!raw.replace(/^properties\//, '');
}

export function getGa4PropertyId(propertyId?: string): string {
  const id = (propertyId ?? optional('GA4_PROPERTY_ID', '')).replace(/^properties\//, '');
  if (!id) {
    throw new Error('GA4 property id not set (pass site.analytics.ga4PropertyId or GA4_PROPERTY_ID)');
  }
  return id;
}

export interface Ga4LandingPage {
  /** Path as reported by GA4, e.g. /blog/my-slug */
  path: string;
  /** Blog slug if path is under /blog/, else empty */
  slug: string;
  sessions: number;
  engagedSessions: number;
  /** engagedSessions / sessions, 0–1 */
  engagementRate: number;
  bounceRate: number;
  /** Seconds */
  avgSessionDuration: number;
  screenPageViews: number;
  /** Key events / conversions (GA4 property-dependent); one session can fire several */
  keyEvents: number;
  /** Sessions with at least one key event ÷ sessions (GA4 sessionKeyEventRate), 0–1 */
  keyEventRate: number;
}

function extractSlug(path: string): string {
  return pageIdFromUrlOrPath(path, { blogOnly: true });
}

/**
 * Organic Search landing pages for a date range.
 * Channel filter: sessionDefaultChannelGroup = "Organic Search".
 */
export async function getOrganicLandingPages(
  startDate: string,
  endDate: string,
  opts: { limit?: number; blogOnly?: boolean; propertyId?: string } = {},
): Promise<Ga4LandingPage[]> {
  const propertyId = getGa4PropertyId(opts.propertyId);
  const auth = getGoogleAuth();
  const analyticsdata = google.analyticsdata({ version: 'v1beta', auth });
  const limit = opts.limit ?? 100;
  const blogOnly = opts.blogOnly ?? true;

  const res = await analyticsdata.properties.runReport({
    property: `properties/${propertyId}`,
    requestBody: {
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: 'landingPagePlusQueryString' }],
      metrics: [
        { name: 'sessions' },
        { name: 'engagedSessions' },
        { name: 'engagementRate' },
        { name: 'bounceRate' },
        { name: 'averageSessionDuration' },
        { name: 'screenPageViews' },
        { name: 'keyEvents' },
        { name: 'sessionKeyEventRate' },
      ],
      dimensionFilter: {
        andGroup: {
          expressions: [
            {
              filter: {
                fieldName: 'sessionDefaultChannelGroup',
                stringFilter: {
                  matchType: 'EXACT',
                  value: 'Organic Search',
                },
              },
            },
            ...(blogOnly
              ? [
                  {
                    filter: {
                      fieldName: 'landingPagePlusQueryString',
                      stringFilter: {
                        matchType: 'CONTAINS',
                        value: '/blog/',
                      },
                    },
                  },
                ]
              : []),
          ],
        },
      },
      orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
      limit: String(limit),
    },
  });

  const rows = res.data.rows ?? [];
  return rows.map((row) => {
    const path = row.dimensionValues?.[0]?.value || '/';
    const sessions = num(row.metricValues?.[0]?.value);
    const engagedSessions = num(row.metricValues?.[1]?.value);
    // Prefer API engagementRate; fall back to ratio
    const engagementRateApi = num(row.metricValues?.[2]?.value);
    const engagementRate =
      engagementRateApi > 0 || sessions === 0
        ? engagementRateApi
        : engagedSessions / sessions;

    return {
      path: path.split('?')[0] || path,
      slug: extractSlug(path),
      sessions,
      engagedSessions,
      engagementRate,
      bounceRate: num(row.metricValues?.[3]?.value),
      avgSessionDuration: num(row.metricValues?.[4]?.value),
      screenPageViews: num(row.metricValues?.[5]?.value),
      keyEvents: num(row.metricValues?.[6]?.value),
      keyEventRate: num(row.metricValues?.[7]?.value),
    };
  });
}

/**
 * Sitewide organic search totals (no page dimension) for the period.
 */
export async function getOrganicTotals(
  startDate: string,
  endDate: string,
  propertyId?: string,
): Promise<{ sessions: number; engagedSessions: number; keyEvents: number; engagementRate: number; keyEventRate: number }> {
  const resolvedId = getGa4PropertyId(propertyId);
  const auth = getGoogleAuth();
  const analyticsdata = google.analyticsdata({ version: 'v1beta', auth });

  const res = await analyticsdata.properties.runReport({
    property: `properties/${resolvedId}`,
    requestBody: {
      dateRanges: [{ startDate, endDate }],
      metrics: [
        { name: 'sessions' },
        { name: 'engagedSessions' },
        { name: 'engagementRate' },
        { name: 'keyEvents' },
        { name: 'sessionKeyEventRate' },
      ],
      dimensionFilter: {
        filter: {
          fieldName: 'sessionDefaultChannelGroup',
          stringFilter: {
            matchType: 'EXACT',
            value: 'Organic Search',
          },
        },
      },
    },
  });

  const m = res.data.rows?.[0]?.metricValues;
  const sessions = num(m?.[0]?.value);
  const engagedSessions = num(m?.[1]?.value);
  const engagementRateApi = num(m?.[2]?.value);
  return {
    sessions,
    engagedSessions,
    engagementRate:
      engagementRateApi > 0 || sessions === 0
        ? engagementRateApi
        : engagedSessions / sessions,
    keyEvents: num(m?.[3]?.value),
    keyEventRate: num(m?.[4]?.value),
  };
}

/**
 * Sources that are AI assistants. `gemini\.google` (not bare "gemini") so an
 * unrelated site named Gemini never counts; "ai-assistant" for a custom channel group.
 */
/** GA4's built-in channel group for assistant referrals. */
export const AI_ASSISTANT_CHANNEL = 'AI Assistant';

export const AI_ASSISTANT_SOURCE_RE =
  'chatgpt|openai|perplexity|gemini\\.google|copilot|claude\\.ai|bing\\.com/chat|you\\.com|phind|poe\\.com|ai-assistant';

export interface Ga4SourceLanding {
  /** sessionSource as GA4 reports it, e.g. chatgpt.com */
  source: string;
  path: string;
  slug: string;
  sessions: number;
  engagedSessions: number;
  keyEvents: number;
  /** Sessions with a key event ÷ sessions, 0–1 */
  keyEventRate: number;
}

/**
 * Sessions referred by AI assistants (ChatGPT, Perplexity, Gemini, Copilot, …)
 * by landing page — the post-click side of AEO. One API call.
 */
export async function getAiAssistantLandings(
  startDate: string,
  endDate: string,
  opts: { limit?: number; propertyId?: string } = {},
): Promise<Ga4SourceLanding[]> {
  const propertyId = getGa4PropertyId(opts.propertyId);
  const auth = getGoogleAuth();
  const analyticsdata = google.analyticsdata({ version: 'v1beta', auth });

  const res = await analyticsdata.properties.runReport({
    property: `properties/${propertyId}`,
    requestBody: {
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: 'sessionSource' }, { name: 'landingPagePlusQueryString' }],
      metrics: [{ name: 'sessions' }, { name: 'engagedSessions' }, { name: 'keyEvents' }, { name: 'sessionKeyEventRate' }],
      dimensionFilter: {
        // GA4 now ships an "AI Assistant" channel group — it is Google's own
        // definition and picks up new assistants without us editing a regex.
        // Union it with the source regex so nothing is missed if the grouping lags.
        orGroup: {
          expressions: [
            {
              filter: {
                fieldName: 'sessionDefaultChannelGroup',
                stringFilter: { matchType: 'EXACT', value: AI_ASSISTANT_CHANNEL },
              },
            },
            {
              filter: {
                fieldName: 'sessionSource',
                stringFilter: { matchType: 'PARTIAL_REGEXP', value: AI_ASSISTANT_SOURCE_RE, caseSensitive: false },
              },
            },
          ],
        },
      },
      orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
      limit: String(opts.limit ?? 200),
    },
  });

  return (res.data.rows ?? []).map((row) => {
    const path = row.dimensionValues?.[1]?.value || '/';
    return {
      source: (row.dimensionValues?.[0]?.value || '').toLowerCase(),
      path: path.split('?')[0] || path,
      slug: extractSlug(path),
      sessions: num(row.metricValues?.[0]?.value),
      engagedSessions: num(row.metricValues?.[1]?.value),
      keyEvents: num(row.metricValues?.[2]?.value),
      keyEventRate: num(row.metricValues?.[3]?.value),
    };
  });
}

export interface AiTrendPeriod {
  /** YYYY-MM */
  month: string;
  sessions: number;
  keyEvents: number;
  /** sessions that fired at least one key event (sessionKeyEventRate x sessions) */
  convertingSessions: number;
  /** false when no key event existed for the whole period — a 0% here means "not measurable", not "nobody converted" */
  measurable: boolean;
  /** true for a month the window only partly covers */
  partial: boolean;
}

/**
 * Monthly AI-assistant referral history.
 *
 * Deliberately keyed on `sessionSource`, NOT the "AI Assistant" channel group:
 * GA4 only began applying that grouping in mid-2026, so a channel-group series
 * shows the traffic appearing from nothing on the month Google shipped the
 * label. The source regex is one definition applied consistently across the
 * whole window, which is what a trend needs.
 */
export async function getAiAssistantMonthly(
  startDate: string,
  endDate: string,
  opts: { keyEventsLiveFrom?: string; propertyId?: string } = {},
): Promise<AiTrendPeriod[]> {
  const propertyId = getGa4PropertyId(opts.propertyId);
  const auth = getGoogleAuth();
  const analyticsdata = google.analyticsdata({ version: 'v1beta', auth });

  const res = await analyticsdata.properties.runReport({
    property: `properties/${propertyId}`,
    requestBody: {
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: 'yearMonth' }],
      metrics: [{ name: 'sessions' }, { name: 'keyEvents' }, { name: 'sessionKeyEventRate' }],
      dimensionFilter: {
        filter: {
          fieldName: 'sessionSource',
          stringFilter: { matchType: 'PARTIAL_REGEXP', value: AI_ASSISTANT_SOURCE_RE, caseSensitive: false },
        },
      },
      orderBys: [{ dimension: { dimensionName: 'yearMonth' } }],
      limit: '60',
    },
  });

  const liveFrom = opts.keyEventsLiveFrom ?? '';
  const endMonth = endDate.slice(0, 7);
  return (res.data.rows ?? []).map((row) => {
    const ym = row.dimensionValues?.[0]?.value ?? '';
    const month = `${ym.slice(0, 4)}-${ym.slice(4, 6)}`;
    const sessions = num(row.metricValues?.[0]?.value);
    const rate = num(row.metricValues?.[2]?.value);
    return {
      month,
      sessions,
      keyEvents: num(row.metricValues?.[1]?.value),
      convertingSessions: Math.round(rate * sessions),
      // A month that ended before the first key event existed cannot show conversions.
      measurable: !liveFrom || month >= liveFrom.slice(0, 7),
      partial: month === endMonth,
    };
  });
}

export interface KeyEventStat {
  eventName: string;
  /** Total fires in the window (one session can fire several). */
  eventCount: number;
  /** Sessions in which it fired at least once. */
  sessions: number;
  /** Fires attributed to the AI Assistant channel group. */
  aiEventCount: number;
  /** Configured as ONCE_PER_EVENT / ONCE_PER_SESSION in the property. */
  countingMethod: string;
  /** Custom key event vs a GA4 default such as `purchase`. */
  custom: boolean;
  /** ISO date the key event was configured — an event created after the window cannot have data in it. */
  createdAt: string;
}

/** Key event names configured on the property (Admin API — read-only scope is enough). */
export async function listKeyEvents(propertyId?: string): Promise<Array<{ eventName: string; countingMethod: string; custom: boolean; createdAt: string }>> {
  const auth = getGoogleAuth();
  const admin = google.analyticsadmin({ version: 'v1beta', auth });
  const res = await admin.properties.keyEvents.list({ parent: `properties/${getGa4PropertyId(propertyId)}` });
  return (res.data.keyEvents ?? [])
    .filter((k) => !!k.eventName)
    .map((k) => ({
      eventName: k.eventName!,
      countingMethod: k.countingMethod ?? 'UNSPECIFIED',
      custom: !!k.custom,
      createdAt: (k.createTime ?? '').slice(0, 10),
    }));
}

/**
 * Every configured key event with its volume in the window — including the ones
 * that fired zero times, which is the only way a dead conversion (configured,
 * never firing) is visible instead of silently reading as "no conversions".
 */
export async function getKeyEventBreakdown(startDate: string, endDate: string, propertyId?: string): Promise<KeyEventStat[]> {
  const configured = await listKeyEvents(propertyId);
  if (configured.length === 0) return [];

  const resolvedId = getGa4PropertyId(propertyId);
  const auth = getGoogleAuth();
  const analyticsdata = google.analyticsdata({ version: 'v1beta', auth });
  const names = configured.map((k) => k.eventName);

  const res = await analyticsdata.properties.runReport({
    property: `properties/${resolvedId}`,
    requestBody: {
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: 'eventName' }, { name: 'sessionDefaultChannelGroup' }],
      metrics: [{ name: 'eventCount' }, { name: 'sessions' }],
      dimensionFilter: { filter: { fieldName: 'eventName', inListFilter: { values: names } } },
      limit: '200',
    },
  });

  const byName = new Map<string, { eventCount: number; sessions: number; aiEventCount: number }>();
  for (const row of res.data.rows ?? []) {
    const name = row.dimensionValues?.[0]?.value ?? '';
    const channel = row.dimensionValues?.[1]?.value ?? '';
    const cur = byName.get(name) ?? { eventCount: 0, sessions: 0, aiEventCount: 0 };
    const count = num(row.metricValues?.[0]?.value);
    cur.eventCount += count;
    cur.sessions += num(row.metricValues?.[1]?.value);
    if (channel === AI_ASSISTANT_CHANNEL) cur.aiEventCount += count;
    byName.set(name, cur);
  }

  return configured
    .map((k) => ({
      ...k,
      eventCount: byName.get(k.eventName)?.eventCount ?? 0,
      sessions: byName.get(k.eventName)?.sessions ?? 0,
      aiEventCount: byName.get(k.eventName)?.aiEventCount ?? 0,
    }))
    .sort((a, b) => b.eventCount - a.eventCount);
}

/**
 * Named engagement events on /blog/ pages — the events the site sends that are
 * not conversions but say whether the content is being used (FAQ expands, etc.).
 */
export async function getBlogEngagementEvents(
  startDate: string,
  endDate: string,
  eventNames: string[],
  propertyId?: string,
): Promise<Array<{ eventName: string; eventCount: number; sessions: number }>> {
  const resolvedId = getGa4PropertyId(propertyId);
  const auth = getGoogleAuth();
  const analyticsdata = google.analyticsdata({ version: 'v1beta', auth });

  const res = await analyticsdata.properties.runReport({
    property: `properties/${resolvedId}`,
    requestBody: {
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: 'eventName' }],
      metrics: [{ name: 'eventCount' }, { name: 'sessions' }],
      dimensionFilter: {
        andGroup: {
          expressions: [
            { filter: { fieldName: 'eventName', inListFilter: { values: eventNames } } },
            { filter: { fieldName: 'pagePath', stringFilter: { matchType: 'CONTAINS', value: '/blog/' } } },
          ],
        },
      },
      orderBys: [{ metric: { metricName: 'eventCount' }, desc: true }],
      limit: '25',
    },
  });

  return (res.data.rows ?? []).map((row) => ({
    eventName: row.dimensionValues?.[0]?.value ?? '',
    eventCount: num(row.metricValues?.[0]?.value),
    sessions: num(row.metricValues?.[1]?.value),
  }));
}

function num(v: string | null | undefined): number {
  if (v == null || v === '') return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// ── Conversions per landing page (all channels) ───────────────────────────

export interface Ga4ConversionLanding {
  path: string;
  slug: string;
  /** Sessions that landed here from ANY channel (the organic report only counts Organic Search). */
  sessions: number;
  /** Fires of the primary key event on those sessions. Events, so a ceiling on converting sessions. */
  conversions: number;
}

/**
 * Sessions and primary-key-event counts per landing page, all channels, one API call. This is what
 * the conversion-gap rule needs when no attribution vendor is connected: a denominator that is not
 * organic-only and a numerator that is the ONE event the site calls its conversion (not every key event).
 *
 * `keyEvents:<eventName>` is GA4's per-event key-event metric: it errors when the event is not marked
 * as a key event, which the caller reads as "conversions unreliable", not as zero.
 */
export async function getLandingConversions(
  startDate: string,
  endDate: string,
  eventName: string,
  opts: { limit?: number; blogOnly?: boolean; propertyId?: string } = {},
): Promise<Ga4ConversionLanding[]> {
  const propertyId = getGa4PropertyId(opts.propertyId);
  const analyticsdata = google.analyticsdata({ version: 'v1beta', auth: getGoogleAuth() });
  const blogOnly = opts.blogOnly ?? true;
  const res = await analyticsdata.properties.runReport({
    property: `properties/${propertyId}`,
    requestBody: {
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: 'landingPagePlusQueryString' }],
      metrics: [{ name: 'sessions' }, { name: `keyEvents:${eventName}` }],
      ...(blogOnly
        ? {
            dimensionFilter: {
              filter: { fieldName: 'landingPagePlusQueryString', stringFilter: { matchType: 'CONTAINS', value: '/blog/' } },
            },
          }
        : {}),
      orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
      limit: String(opts.limit ?? 1000),
    },
  });
  return (res.data.rows ?? []).map((row) => {
    const path = row.dimensionValues?.[0]?.value || '/';
    return {
      path: path.split('?')[0] || path,
      slug: extractSlug(path),
      sessions: num(row.metricValues?.[0]?.value),
      conversions: num(row.metricValues?.[1]?.value),
    };
  });
}

export { extractSlug as extractBlogSlugFromPath };
