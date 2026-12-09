/**
 * Pure math utilities for trend analysis.
 * No external dependencies.
 */

export function linearRegressionSlope(values: number[]): number | null {
  const n = values.length;
  if (n < 3) return null;

  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumX2 = 0;

  for (let i = 0; i < n; i++) {
    sumX += i;
    sumY += values[i];
    sumXY += i * values[i];
    sumX2 += i * i;
  }

  const denominator = n * sumX2 - sumX * sumX;
  if (denominator === 0) return 0;

  return (n * sumXY - sumX * sumY) / denominator;
}

/**
 * Least-squares slope of y over explicit x values. Use calendar-day offsets
 * as x so days without a GSC row don't compress the axis — the index-based
 * variant above reports "/day" but is really "/row".
 */
export function linearRegressionSlopeXY(points: Array<{ x: number; y: number }>): number | null {
  const n = points.length;
  if (n < 3) return null;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumX2 = 0;
  for (const p of points) {
    sumX += p.x;
    sumY += p.y;
    sumXY += p.x * p.y;
    sumX2 += p.x * p.x;
  }
  const denominator = n * sumX2 - sumX * sumX;
  if (denominator === 0) return 0;
  return (n * sumXY - sumX * sumY) / denominator;
}

/**
 * Zero-fill a daily series onto a contiguous calendar axis (a day with no GSC
 * row had no impressions). Returns y values indexed by day offset from the
 * first date.
 */
export function zeroFillDaily(
  daily: Array<{ date: string; value: number }>,
): number[] {
  if (daily.length === 0) return [];
  const sorted = [...daily].sort((a, b) => a.date.localeCompare(b.date));
  const day0 = Date.parse(`${sorted[0].date}T00:00:00Z`);
  const idx = (d: string) => Math.round((Date.parse(`${d}T00:00:00Z`) - day0) / 86_400_000);
  const last = idx(sorted[sorted.length - 1].date);
  const out = new Array<number>(last + 1).fill(0);
  for (const d of sorted) out[idx(d.date)] = d.value;
  return out;
}

export function movingAverage(values: number[], window: number): number[] {
  if (window >= values.length || window <= 1) return [...values];

  const result: number[] = [];
  for (let i = 0; i <= values.length - window; i++) {
    let sum = 0;
    for (let j = i; j < i + window; j++) {
      sum += values[j];
    }
    result.push(sum / window);
  }
  return result;
}
