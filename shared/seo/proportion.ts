/**
 * Conversion rates with honest error bars.
 *
 * A rate computed from a handful of sessions looks identical to one computed
 * from thousands — "71.4% vs 32.4%" reads as a finding when it is 5 sessions
 * out of 7. Every rate this repo reports for a small segment goes through here
 * so the sample size and interval travel with the number.
 */

/** Below this many observations a rate is indicative, never a measurement. */
export const MIN_RATE_SAMPLE = 30;

const Z = 1.96; // 95%

export interface Proportion {
  /** Successes (e.g. sessions that fired a key event). */
  k: number;
  /** Trials (e.g. sessions). */
  n: number;
  /** k / n, 0–1 */
  rate: number;
  /** Wilson score interval bounds, 0–1 */
  low: number;
  high: number;
  /** n >= MIN_RATE_SAMPLE */
  reliable: boolean;
}

/**
 * Wilson score interval — behaves sensibly at small n and near 0/1, unlike the
 * normal approximation, which happily reports impossible bounds for 5-of-7.
 */
export function proportion(k: number, n: number): Proportion {
  if (!(n > 0)) return { k: 0, n: 0, rate: 0, low: 0, high: 0, reliable: false };
  const successes = Math.max(0, Math.min(k, n));
  const rate = successes / n;
  const denominator = 1 + (Z * Z) / n;
  const centre = rate + (Z * Z) / (2 * n);
  const margin = Z * Math.sqrt((rate * (1 - rate)) / n + (Z * Z) / (4 * n * n));
  return {
    k: successes,
    n,
    rate,
    low: Math.max(0, (centre - margin) / denominator),
    high: Math.min(1, (centre + margin) / denominator),
    reliable: n >= MIN_RATE_SAMPLE,
  };
}

/**
 * True when the two intervals do not overlap — the only case where "A converts
 * better than B" is supportable from these counts alone.
 */
export function separable(a: Proportion, b: Proportion): boolean {
  if (a.n === 0 || b.n === 0) return false;
  return a.low > b.high || b.low > a.high;
}

/** e.g. "71.4% [36–92%, n=7]" */
export function formatRate(p: Proportion): string {
  if (p.n === 0) return 'n/a';
  return `${(p.rate * 100).toFixed(1)}% [${(p.low * 100).toFixed(0)}–${(p.high * 100).toFixed(0)}%, n=${p.n}]`;
}

/**
 * How many more observations before the interval is worth reading, roughly.
 * Returns 0 once the sample clears MIN_RATE_SAMPLE.
 */
export function sessionsNeeded(p: Proportion): number {
  return Math.max(0, MIN_RATE_SAMPLE - p.n);
}
