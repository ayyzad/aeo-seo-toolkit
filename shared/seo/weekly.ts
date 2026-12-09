/**
 * Weekly aggregation of GSC daily rows with honest partial-week handling.
 *
 * GSC reports lag ~2–3 days and a lookback window rarely starts on a Sunday, so
 * the first and last buckets are usually short. Without flagging them the
 * trailing week always reads as a drop. Callers should only draw trend arrows
 * between complete weeks.
 */

export interface DailyRow {
  /** yyyy-mm-dd */
  date: string;
  impressions: number;
  clicks: number;
  position: number;
}

export type PartialReason = 'window-start' | 'trailing' | 'lag';

export interface WeekSummary {
  /** Sunday that starts the week, yyyy-mm-dd */
  weekStart: string;
  impressions: number;
  clicks: number;
  ctr: number;
  position: number;
  /** Days with data in this bucket (max 7). */
  days: number;
  partial: boolean;
  partialReason?: PartialReason;
}

function utc(date: string): Date {
  return new Date(date + 'T00:00:00Z');
}

function fmt(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function sundayOf(date: string): string {
  const d = utc(date);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return fmt(d);
}

export function summarizeWeeks(
  rows: DailyRow[],
  opts: { lagDays?: number; asOf?: string } = {},
): WeekSummary[] {
  const lagDays = Math.max(0, opts.lagDays ?? 0);
  let cutoff: string | null = null;
  if (lagDays > 0) {
    const asOf = opts.asOf ? utc(opts.asOf) : new Date();
    asOf.setUTCDate(asOf.getUTCDate() - lagDays);
    cutoff = fmt(asOf);
  }

  const kept = rows.filter((r) => !cutoff || r.date <= cutoff);
  const lagTrimmed = kept.length !== rows.length;

  const buckets = new Map<string, { imp: number; clk: number; posW: number; posN: number; days: number }>();
  for (const r of kept) {
    const key = sundayOf(r.date);
    const b = buckets.get(key) || { imp: 0, clk: 0, posW: 0, posN: 0, days: 0 };
    b.imp += r.impressions;
    b.clk += r.clicks;
    b.days++;
    // Impression-weighted: a quiet day's position must not count like a busy one.
    if (r.position > 0 && r.impressions > 0) {
      b.posW += r.position * r.impressions;
      b.posN += r.impressions;
    }
    buckets.set(key, b);
  }

  const keys = [...buckets.keys()].sort();
  return keys.map((weekStart, i) => {
    const b = buckets.get(weekStart)!;
    const partial = b.days < 7;
    let partialReason: PartialReason | undefined;
    if (partial) {
      if (i === keys.length - 1 && keys.length > 1) partialReason = lagTrimmed ? 'lag' : 'trailing';
      else if (i === 0) partialReason = 'window-start';
      else partialReason = 'trailing';
    }
    return {
      weekStart,
      impressions: b.imp,
      clicks: b.clk,
      ctr: b.imp > 0 ? b.clk / b.imp : 0,
      position: b.posN > 0 ? b.posW / b.posN : 0,
      days: b.days,
      partial,
      ...(partialReason ? { partialReason } : {}),
    };
  });
}
