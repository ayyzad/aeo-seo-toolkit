import { describe, it, expect } from 'vitest';
import { proportion, separable, formatRate, sessionsNeeded, MIN_RATE_SAMPLE } from '../proportion.js';

describe('proportion', () => {
  it('matches the Wilson interval for the 5-of-7 case that started this', () => {
    const p = proportion(5, 7);
    expect(p.rate).toBeCloseTo(0.714, 3);
    expect(p.low).toBeCloseTo(0.359, 2);
    expect(p.high).toBeCloseTo(0.918, 2);
    expect(p.reliable).toBe(false);
  });

  it('tightens as n grows', () => {
    const small = proportion(67, 207);
    const big = proportion(670, 2070);
    expect(small.rate).toBeCloseTo(big.rate, 3);
    expect(big.high - big.low).toBeLessThan(small.high - small.low);
    expect(small.reliable).toBe(true);
  });

  it('never reports impossible bounds at the extremes', () => {
    const none = proportion(0, 5);
    const all = proportion(5, 5);
    expect(none.low).toBe(0);
    expect(none.high).toBeLessThanOrEqual(1);
    expect(all.high).toBeLessThanOrEqual(1);
    expect(all.low).toBeGreaterThan(0);
  });

  it('handles empty and out-of-range inputs', () => {
    expect(proportion(0, 0).rate).toBe(0);
    expect(proportion(0, 0).reliable).toBe(false);
    expect(proportion(9, 5).k).toBe(5); // clamped
    expect(proportion(-1, 5).k).toBe(0);
  });
});

describe('separable', () => {
  it('refuses to separate the AI-vs-organic sample that overlaps', () => {
    const ai = proportion(5, 7); // 71.4% [36–92%]
    const organic = proportion(67, 207); // 32.4% [26–39%]
    expect(separable(ai, organic)).toBe(false);
  });

  it('separates when the intervals genuinely clear each other', () => {
    const a = proportion(90, 100);
    const b = proportion(10, 100);
    expect(separable(a, b)).toBe(true);
  });

  it('is false when either side has no observations', () => {
    expect(separable(proportion(1, 1), proportion(0, 0))).toBe(false);
  });
});

describe('formatting', () => {
  it('carries the interval and sample size', () => {
    expect(formatRate(proportion(5, 7))).toBe('71.4% [36–92%, n=7]');
    expect(formatRate(proportion(0, 0))).toBe('n/a');
  });

  it('reports how far a sample is from usable', () => {
    expect(sessionsNeeded(proportion(5, 7))).toBe(MIN_RATE_SAMPLE - 7);
    expect(sessionsNeeded(proportion(50, 100))).toBe(0);
  });
});
