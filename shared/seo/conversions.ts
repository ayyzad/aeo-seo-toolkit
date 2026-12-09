/**
 * The vendor-neutral conversion join: GA4's primary key event per landing page, all channels.
 *
 * The conversion-gap and channel-yield rules read `conversions` and `allChannelSessions` and
 * `conversionsReliable` off observations (see decisions/rules/seo.ts). This module supplies them from
 * GA4 alone, so the rules work with no attribution vendor connected. Singular and friends write the
 * same names; see docs/sources/conversion-connectors.md.
 *
 * The guard matters more than the join: a key event that never fires, was created mid-window or is not
 * a key event at all reads as "0% conversion" everywhere, which the rules would act on. Unreliable
 * conversions are still written, flagged, and the rules ignore them.
 */

import type { ConversionJoinInput, Ga4ConversionInput } from './snapshot.js';

export interface ReliabilityInput {
  /** site.analytics.primaryKeyEvent; '' when the site has none. */
  event: string;
  /** GA4 error text when the per-event report was refused (usually: not marked as a key event). */
  error?: string;
  rows: Ga4ConversionInput[];
  startDate: string;
  /** When GA4 says the key event was created (ISO date), if known. */
  eventCreatedAt?: string | null;
}

export interface Reliability {
  reliable: boolean;
  reason?: string;
}

/**
 * Trust conversions only when the event is configured, GA4 accepted it, it fired at least once in the
 * window and it already existed on the first day of the window.
 */
export function assessConversionReliability(i: ReliabilityInput): Reliability {
  if (!i.event) return { reliable: false, reason: 'no primaryKeyEvent configured for this site' };
  if (i.error) return { reliable: false, reason: `GA4 refused the event "${i.event}" (is it marked as a key event?): ${i.error.slice(0, 120)}` };
  const total = i.rows.reduce((n, r) => n + r.conversions, 0);
  if (i.rows.reduce((n, r) => n + r.sessions, 0) === 0) return { reliable: false, reason: 'no landing-page sessions in the window' };
  if (total === 0) return { reliable: false, reason: `"${i.event}" fired 0 times in the window (not firing, or not yet created)` };
  if (i.eventCreatedAt && i.eventCreatedAt > i.startDate) {
    return { reliable: false, reason: `"${i.event}" was created ${i.eventCreatedAt}, after the window opened (${i.startDate}): earlier days read 0` };
  }
  return { reliable: true };
}

export interface ConversionFetchers {
  landingConversions: (start: string, end: string, event: string) => Promise<Ga4ConversionInput[]>;
  /** Creation date of the key event, or null when unknown. May throw (admin scope missing): ignored. */
  eventCreatedAt?: (event: string) => Promise<string | null>;
}

/** Pull and judge the join. Never throws: a failed pull is a flagged, empty join. */
export async function pullConversionJoin(
  startDate: string,
  endDate: string,
  event: string,
  fetchers: ConversionFetchers,
): Promise<ConversionJoinInput> {
  if (!event) {
    return { event, rows: [], ...assessConversionReliability({ event, rows: [], startDate }) };
  }
  let rows: Ga4ConversionInput[] = [];
  let error: string | undefined;
  try {
    rows = await fetchers.landingConversions(startDate, endDate, event);
  } catch (err: any) {
    error = String(err?.message ?? err);
  }
  let eventCreatedAt: string | null = null;
  if (!error && fetchers.eventCreatedAt) {
    try {
      eventCreatedAt = await fetchers.eventCreatedAt(event);
    } catch {
      /* admin scope is optional; without it the creation-date check is skipped */
    }
  }
  return { event, rows, ...assessConversionReliability({ event, error, rows, startDate, eventCreatedAt }) };
}
