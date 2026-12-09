/**
 * Before/after measurement windows around a change date, shared by check-meta
 * and check-content so both compare like with like.
 */

import type { DailyMetric } from '../shared/lib/gsc.js';
import { fmtDate, gscDataEnd } from './dates.js';

/** Minimum impressions on a side before a before/after verdict means anything. */
export const MIN_BASELINE_IMPRESSIONS = 30;

export function addDays(isoDate: string, delta: number): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return fmtDate(d);
}

export interface WindowSums {
  impressions: number;
  clicks: number;
  ctr: number;
  /** Impression-weighted average position */
  position: number;
  daysWithData: number;
}

export function sumWindow(daily: DailyMetric[], start: string, end: string): WindowSums {
  const rows = daily.filter((r) => r.date >= start && r.date <= end);
  const impressions = rows.reduce((s, r) => s + r.impressions, 0);
  const clicks = rows.reduce((s, r) => s + r.clicks, 0);
  let posWeight = 0;
  let posSum = 0;
  for (const r of rows) {
    if (r.impressions > 0) {
      posSum += r.position * r.impressions;
      posWeight += r.impressions;
    }
  }
  return {
    impressions,
    clicks,
    ctr: impressions > 0 ? clicks / impressions : 0,
    position: posWeight > 0 ? posSum / posWeight : 0,
    daysWithData: rows.length,
  };
}

export interface EqualWindows {
  /** Full-length pre window (for fetching) */
  preStart: string;
  preEnd: string;
  /** Pre window trimmed to the post window's actual length (for comparing) */
  preStartAligned: string;
  postStart: string;
  postEnd: string;
  /** Calendar days in the post window after capping at the data end */
  postLen: number;
  alignedDays: number;
}

/**
 * Pre: [clockStart − N, clockStart − 1]. Post: [clockStart, clockStart + N − 1]
 * capped at the last complete GSC day; the pre window is then shortened to
 * the same length so both sides cover equal day counts.
 */
export function equalWindows(
  clockStart: string,
  windowDays: number,
  dataEnd: string = fmtDate(gscDataEnd()),
): EqualWindows {
  const preEnd = addDays(clockStart, -1);
  const preStart = addDays(preEnd, -(windowDays - 1));
  const postStart = clockStart;
  let postEnd = addDays(clockStart, windowDays - 1);
  if (postEnd > dataEnd) postEnd = dataEnd;
  const postLen = Math.max(
    0,
    Math.round((Date.parse(`${postEnd}T12:00:00Z`) - Date.parse(`${postStart}T12:00:00Z`)) / 86_400_000) + 1,
  );
  const alignedDays = Math.min(windowDays, postLen);
  const preStartAligned = addDays(preEnd, -(alignedDays - 1));
  return { preStart, preEnd, preStartAligned, postStart, postEnd, postLen, alignedDays };
}
