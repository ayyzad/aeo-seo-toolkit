import { describe, it, expect } from 'vitest';
import { linearRegressionSlope, linearRegressionSlopeXY, movingAverage, zeroFillDaily } from '../optimize/trend.js';

describe('linearRegressionSlope', () => {
  it('returns positive slope for increasing data', () => {
    const data = [1, 2, 3, 4, 5];
    const slope = linearRegressionSlope(data);
    expect(slope).toBeCloseTo(1.0, 1);
  });

  it('returns negative slope for decreasing data', () => {
    const data = [5, 4, 3, 2, 1];
    const slope = linearRegressionSlope(data);
    expect(slope).toBeCloseTo(-1.0, 1);
  });

  it('returns near-zero slope for flat data', () => {
    const data = [5, 5, 5, 5, 5];
    const slope = linearRegressionSlope(data);
    expect(slope).not.toBeNull();
    expect(Math.abs(slope!)).toBeLessThan(0.01);
  });

  it('returns null for fewer than 3 data points', () => {
    expect(linearRegressionSlope([1, 2])).toBeNull();
    expect(linearRegressionSlope([])).toBeNull();
  });

  it('handles noisy but trending data', () => {
    const data = [1, 3, 2, 4, 3, 5, 4, 6];
    const slope = linearRegressionSlope(data);
    expect(slope).toBeGreaterThan(0);
  });
});

describe('linearRegressionSlopeXY / zeroFillDaily', () => {
  it('uses calendar-day spacing so gaps do not compress the slope', () => {
    // Same y values; the second series has a 10-day hole, so its per-day slope is smaller.
    const dense = [0, 1, 2, 3].map((x) => ({ x, y: x * 2 }));
    const sparse = [0, 1, 2, 13].map((x, i) => ({ x, y: i * 2 }));
    expect(linearRegressionSlopeXY(dense)).toBeCloseTo(2, 6);
    expect(linearRegressionSlopeXY(sparse)!).toBeLessThan(1);
    expect(linearRegressionSlope([0, 2, 4, 6])).toBeCloseTo(2, 6); // index-based ignores the gap
  });

  it('zero-fills missing calendar days', () => {
    expect(
      zeroFillDaily([
        { date: '2026-08-01', value: 5 },
        { date: '2026-08-04', value: 7 },
      ]),
    ).toEqual([5, 0, 0, 7]);
    expect(zeroFillDaily([])).toEqual([]);
  });
});

describe('movingAverage', () => {
  it('smooths data with given window size', () => {
    const data = [1, 2, 3, 4, 5, 6, 7];
    const smoothed = movingAverage(data, 3);
    expect(smoothed).toHaveLength(5);
    expect(smoothed[0]).toBeCloseTo(2, 1);
    expect(smoothed[1]).toBeCloseTo(3, 1);
  });

  it('returns original data if window >= data length', () => {
    const data = [1, 2, 3];
    const smoothed = movingAverage(data, 5);
    expect(smoothed).toEqual(data);
  });
});
