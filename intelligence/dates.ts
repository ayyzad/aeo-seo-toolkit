/**
 * Shared date helpers for GSC-backed scripts (health, check-meta, check-content,
 * optimize-meta, diagnose, decay, rising-queries). Google Search Console dates
 * are plain `yyyy-mm-dd` and inclusive on both ends.
 *
 * Two conventions every window follows:
 *  - An N-day window is exactly N calendar days (end − (N−1) … end), and the
 *    prior window ends the day before the recent one starts — no shared day.
 *  - Windows end at `gscDataEnd()` (today − 2, UTC) unless the caller passes an
 *    end, because GSC's last two days are usually incomplete.
 */

/** GSC normally has complete data up to today − 2; today − 3 on slow days. */
export const GSC_LAG_DAYS = 2;

/** Format a Date as a GSC-style `yyyy-mm-dd` string (UTC calendar day). */
export function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Whole days since `date` (rounded up), for "N days ago" labels. */
export function daysSince(date: string | Date, now: number = Date.now()): number {
  const then = typeof date === 'string' ? new Date(date).getTime() : date.getTime();
  return Math.ceil((now - then) / 86_400_000);
}

/** A copy of `date` shifted by `delta` UTC days. */
export function shiftDays(date: Date, delta: number): Date {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() + delta);
  return d;
}

/** The last calendar day GSC can be trusted to have complete data for. */
export function gscDataEnd(lagDays: number = GSC_LAG_DAYS, now: Date = new Date()): Date {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return shiftDays(today, -Math.max(0, lagDays));
}

/** An inclusive `days`-day window ending at `end` (default: last complete GSC day). */
export function lookbackWindow(
  days: number,
  end: Date = gscDataEnd(),
): { startDate: Date; endDate: Date } {
  return { startDate: shiftDays(end, -(days - 1)), endDate: new Date(end) };
}

/**
 * Two contiguous `days`-day windows: recent ends at `end`, prior ends the day
 * before recent starts. Equal length, no shared day — a query seen only on the
 * boundary day is counted exactly once.
 */
export function adjacentWindows(
  days: number,
  end: Date = gscDataEnd(),
): { recentStart: Date; recentEnd: Date; priorStart: Date; priorEnd: Date } {
  const recentEnd = new Date(end);
  const recentStart = shiftDays(recentEnd, -(days - 1));
  const priorEnd = shiftDays(recentStart, -1);
  const priorStart = shiftDays(priorEnd, -(days - 1));
  return { recentStart, recentEnd, priorStart, priorEnd };
}
