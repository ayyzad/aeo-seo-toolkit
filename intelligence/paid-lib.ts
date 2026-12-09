/**
 * Paid-campaign analysis: what the money bought, and whether it moved anything.
 *
 * Two traps this module exists to avoid, both hit on the first manual pass:
 *
 *  1. `advertiserAdCost` reported against `yearMonth` inflates by ~13x — GA4
 *     re-attributes daily cost across the month for each session date. Cost is
 *     only trustworthy against the campaign dimension alone, or campaign x
 *     `date`. Both agree; `yearMonth` does not. See assertCostShape().
 *  2. A key event created mid-flight makes every earlier month look like a 0%
 *     conversion rate. Those months are unmeasurable, not bad.
 */

import { proportion, separable, type Proportion } from '../shared/seo/proportion.js';

/** Cost metrics are only valid against these dimension shapes. */
export const VALID_COST_DIMENSIONS = ['campaign', 'campaign+date'] as const;
export type CostDimensionShape = (typeof VALID_COST_DIMENSIONS)[number];

/**
 * Guard so nobody re-introduces the 13x bug by adding a month dimension.
 * Throws rather than returning a wrong number quietly.
 */
export function assertCostShape(shape: string): asserts shape is CostDimensionShape {
  if (!VALID_COST_DIMENSIONS.includes(shape as CostDimensionShape)) {
    throw new Error(
      `Ad cost cannot be queried by "${shape}". GA4 re-attributes daily cost across coarser periods ` +
        `(a yearMonth query inflated real spend about 13x). Use ${VALID_COST_DIMENSIONS.join(' or ')}.`,
    );
  }
}

export interface CampaignPerf {
  campaign: string;
  cost: number;
  clicks: number;
  impressions: number;
  sessions: number;
  /** Sessions that fired at least one key event. */
  convertingSessions: number;
  keyEvents: number;
}

export interface CampaignVerdict extends CampaignPerf {
  cpc: number;
  /** Cost per converting session; null when nothing converted. */
  costPerConversion: number | null;
  convRate: Proportion;
  /** Judged against the site's own non-paid baseline, not an industry number. */
  verdict: 'working' | 'underperforming' | 'no-conversions' | 'too-early';
}

export function judgeCampaign(perf: CampaignPerf, baseline: Proportion): CampaignVerdict {
  const cpc = perf.clicks > 0 ? perf.cost / perf.clicks : 0;
  const convRate = proportion(perf.convertingSessions, perf.sessions);
  const costPerConversion = perf.convertingSessions > 0 ? perf.cost / perf.convertingSessions : null;

  let verdict: CampaignVerdict['verdict'];
  if (perf.sessions < 30) verdict = 'too-early';
  else if (perf.convertingSessions === 0) verdict = 'no-conversions';
  else if (convRate.rate >= baseline.rate) verdict = 'working';
  else verdict = separable(convRate, baseline) ? 'underperforming' : 'working';

  return { ...perf, cpc, costPerConversion, convRate, verdict };
}

export interface ChannelRate {
  channel: string;
  sessions: number;
  convRate: Proportion;
  isPaid: boolean;
}

const PAID_CHANNEL = /paid|display|cross-network|shopping/i;

export function buildChannelRates(rows: Array<{ channel: string; sessions: number; rate: number }>): ChannelRate[] {
  return rows
    .map((r) => ({
      channel: r.channel,
      sessions: r.sessions,
      convRate: proportion(Math.round(r.rate * r.sessions), r.sessions),
      isPaid: PAID_CHANNEL.test(r.channel),
    }))
    .sort((a, b) => b.convRate.rate - a.convRate.rate);
}

/** The site's own non-paid conversion rate — the only fair bar for paid. */
export function organicBaseline(channels: ChannelRate[]): Proportion {
  const organic = channels.filter((c) => !c.isPaid && !/direct|unassigned/i.test(c.channel));
  const n = organic.reduce((s, c) => s + c.convRate.n, 0);
  const k = organic.reduce((s, c) => s + c.convRate.k, 0);
  return proportion(k, n);
}

export interface GrowthMonth {
  month: string;
  newUsers: number;
  sessions: number;
  keyEvents: number;
  /** Campaigns with spend in this month. */
  campaigns: string[];
  spend: number;
  /** False when no key event existed for the whole month — a 0 here means nothing. */
  measurable: boolean;
}

/**
 * Did paid months grow the top line? Compares new users in months with spend
 * against months without, on the same series.
 *
 * This is a before/after on observational data — seasonality, launches and PR
 * all live in here too. It shows association, never causation, and the report
 * says so.
 */
export function growthDuringSpend(months: GrowthMonth[]): {
  withSpend: { months: number; avgNewUsers: number; totalSpend: number };
  withoutSpend: { months: number; avgNewUsers: number };
  multiple: number | null;
  /** Months whose conversion figures cannot be read because tracking did not exist. */
  unmeasurable: string[];
} {
  const paid = months.filter((m) => m.spend > 0);
  const unpaid = months.filter((m) => m.spend === 0);
  const avg = (rows: GrowthMonth[]) => (rows.length ? rows.reduce((s, m) => s + m.newUsers, 0) / rows.length : 0);
  const a = avg(paid);
  const b = avg(unpaid);
  return {
    withSpend: { months: paid.length, avgNewUsers: a, totalSpend: paid.reduce((s, m) => s + m.spend, 0) },
    withoutSpend: { months: unpaid.length, avgNewUsers: b },
    // Null unless BOTH sides exist. With no paid months a/b is 0, which would
    // print as "0x" and read as "spend reduced growth to nothing".
    multiple: paid.length > 0 && unpaid.length > 0 && b > 0 ? a / b : null,
    unmeasurable: months.filter((m) => !m.measurable).map((m) => m.month),
  };
}

/**
 * Traffic can rise while quality falls. Conversion rate per month, restricted
 * to months where conversion was measurable at all.
 */
export function qualityByMonth(months: GrowthMonth[]): Array<{ month: string; sessions: number; rate: Proportion; spend: number }> {
  return months
    .filter((m) => m.measurable && m.sessions > 0)
    .map((m) => ({
      month: m.month,
      sessions: m.sessions,
      // keyEvents overcounts sessions (one session can fire several); this is a
      // ceiling on the converting-session rate, and labelled as such.
      rate: proportion(Math.min(m.keyEvents, m.sessions), m.sessions),
      spend: m.spend,
    }));
}

export interface MetaRow {
  campaign: string;
  spend: number;
  impressions: number;
  clicks: number;
  results: number;
  /**
   * What "Results" actually counts — Meta's own `Result indicator`. A campaign
   * optimised for link clicks reports 3,245 "results" that are clicks, not
   * customers. Without this the column reads as conversions and flatters badly.
   */
  resultType?: string;
  /** Landing page views: the closest thing in a Meta export to a site session. */
  landingPageViews?: number;
  /** Reporting window the export covers, when the file states it. */
  from?: string;
  to?: string;
}

/** True when the campaign's "results" are a site conversion rather than a click or view. */
export function isConversionResult(resultType: string | undefined): boolean {
  if (!resultType) return false;
  return !/link_click|profile_visit|post_engagement|impression|reach|video_view|page_engagement|landing_page_view/i.test(
    resultType,
  );
}

export interface MetaExport {
  rows: MetaRow[];
  /** Coverage window across all rows. */
  from: string;
  to: string;
  totalSpend: number;
}

/**
 * An export whose window misses the months the traffic actually ran reads as
 * "Meta cost nothing", which is the opposite of the truth. Compare coverage
 * against the months GA4 saw paid-social sessions.
 */
export function metaCoverageGap(
  exp: MetaExport,
  paidSocialMonths: Array<{ month: string; sessions: number }>,
): { missing: Array<{ month: string; sessions: number }>; covered: number } {
  const active = paidSocialMonths.filter((m) => m.sessions >= 10);
  if (!exp.from || !exp.to) return { missing: active, covered: 0 };
  const fromM = exp.from.slice(0, 7);
  const toM = exp.to.slice(0, 7);
  const missing = active.filter((m) => m.month < fromM || m.month > toM);
  return { missing, covered: active.length - missing.length };
}

/**
 * Parse a Meta Ads Manager CSV export. Header names differ between export
 * presets and locales, so match tolerantly rather than demanding one schema.
 */
export function parseMetaCsv(csv: string): MetaRow[] {
  return parseMetaExport(csv).rows;
}

export function parseMetaExport(csv: string): MetaExport {
  const empty: MetaExport = { rows: [], from: '', to: '', totalSpend: 0 };
  const lines = csv.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return empty;
  const split = (line: string) => {
    const out: string[] = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (quoted && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else quoted = !quoted;
      } else if (ch === ',' && !quoted) {
        out.push(cur);
        cur = '';
      } else cur += ch;
    }
    out.push(cur);
    return out.map((s) => s.trim());
  };
  const headers = split(lines[0]).map((h) => h.toLowerCase());
  // Needles are tried in PRIORITY order, not header order. Scanning headers
  // first matched "Cost per results" for spend (it contains "cost") ahead of
  // "Amount spent (USD)", reporting $926.12 of spend as $1.61.
  const find = (...needles: string[]) => {
    for (const needle of needles) {
      const i = headers.findIndex((h) => h.includes(needle));
      if (i !== -1) return i;
    }
    return -1;
  };
  const iName = find('campaign name', 'campaign');
  const iSpend = find('amount spent', 'spend', 'cost');
  const iImpr = find('impression');
  const iClicks = find('link click', 'clicks');
  const iResults = find('result', 'conversion', 'purchase');
  const iResultType = find('result indicator');
  const iLpv = find('landing page view');
  const iFrom = find('reporting starts', 'date start', 'day');
  const iTo = find('reporting ends', 'date stop');
  if (iName === -1) return empty;

  const num = (v: string | undefined) => {
    const n = Number(String(v ?? '').replace(/[^0-9.\-]/g, ''));
    return Number.isFinite(n) ? n : 0;
  };
  const rows = lines
    .slice(1)
    .map((line) => {
      const c = split(line);
      return {
        campaign: c[iName] ?? '',
        spend: iSpend === -1 ? 0 : num(c[iSpend]),
        impressions: iImpr === -1 ? 0 : num(c[iImpr]),
        clicks: iClicks === -1 ? 0 : num(c[iClicks]),
        results: iResults === -1 ? 0 : num(c[iResults]),
        ...(iResultType !== -1 && c[iResultType] ? { resultType: c[iResultType] } : {}),
        ...(iLpv !== -1 && c[iLpv] ? { landingPageViews: num(c[iLpv]) } : {}),
        ...(iFrom !== -1 && c[iFrom] ? { from: c[iFrom] } : {}),
        ...(iTo !== -1 && c[iTo] ? { to: c[iTo] } : {}),
      };
    })
    .filter((r) => r.campaign && !/^total/i.test(r.campaign));

  // Implausible-CPC guard: real Meta CPCs are cents, not thousandths. If the
  // matched spend column implies one, we almost certainly grabbed a cost-per-X
  // column instead of total spend.
  const totalClicks = rows.reduce((t, r) => t + r.clicks, 0);
  const totalSpendRaw = rows.reduce((t, r) => t + r.spend, 0);
  if (totalClicks > 100 && totalSpendRaw > 0 && totalSpendRaw / totalClicks < 0.005) {
    throw new Error(
      `Meta CSV: spend column looks wrong — $${totalSpendRaw.toFixed(2)} across ${totalClicks} clicks is ` +
        `$${(totalSpendRaw / totalClicks).toFixed(4)}/click. Check the export has an "Amount spent" column.`,
    );
  }

  const froms = rows.map((r) => r.from).filter(Boolean).sort() as string[];
  const tos = rows.map((r) => r.to).filter(Boolean).sort() as string[];
  return {
    rows,
    from: froms[0] ?? '',
    to: tos[tos.length - 1] ?? '',
    totalSpend: rows.reduce((s, r) => s + r.spend, 0),
  };
}
