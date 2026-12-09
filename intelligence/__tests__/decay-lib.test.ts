import { describe, it, expect } from 'vitest';
import { assembleBuckets, bucketRanges, detectDecay, type Bucket } from '../decay-lib.js';
import { fmtDate } from '../dates.js';
import type { GscRow } from '../../shared/lib/gsc.js';

const row = (url: string, impressions: number, clicks = 0, position = 5): GscRow => ({
  keys: [url],
  impressions,
  clicks,
  ctr: impressions ? clicks / impressions : 0,
  position,
});

describe('bucketRanges', () => {
  it('produces contiguous, non-overlapping buckets ending at the given day', () => {
    const ranges = bucketRanges(180, 6, new Date('2026-08-21T00:00:00Z'));
    expect(ranges).toHaveLength(6);
    expect(fmtDate(ranges[5].end)).toBe('2026-08-21');
    for (let i = 1; i < ranges.length; i++) {
      const prevEnd = ranges[i - 1].end.getTime();
      const start = ranges[i].start.getTime();
      expect((start - prevEnd) / 86_400_000).toBe(1);
    }
    for (const r of ranges) expect((r.end.getTime() - r.start.getTime()) / 86_400_000 + 1).toBe(30);
  });
});

describe('assembleBuckets', () => {
  const ranges = bucketRanges(60, 2, new Date('2026-08-21T00:00:00Z'));

  it('merges www/apex variants inside a bucket instead of pushing twice', () => {
    const pages = assembleBuckets(ranges, [
      [row('https://brewline.example/blog/grinder-guide', 72), row('https://www.brewline.example/blog/grinder-guide', 53)],
      [row('https://brewline.example/blog/grinder-guide', 296)],
    ]);
    const series = pages.get('/blog/grinder-guide')!;
    expect(series).toHaveLength(2);
    expect(series.map((b) => b.impressions)).toEqual([125, 296]);
    // Growth, not "−99% decay"
    expect(detectDecay(pages, { minImpressions: 30, minDrop: 0.3, includeNew: false })).toEqual([]);
  });

  it('zero-fills buckets where a page is absent, keeping series aligned', () => {
    const pages = assembleBuckets(ranges, [[row('https://h/blog/a', 40)], [row('https://h/blog/b', 40)]]);
    expect(pages.get('/blog/a')!.map((b) => b.impressions)).toEqual([40, 0]);
    expect(pages.get('/blog/b')!.map((b) => b.impressions)).toEqual([0, 40]);
  });
});

describe('detectDecay', () => {
  const b = (impressions: number, position = 5): Bucket => ({ start: 'x', end: 'y', impressions, clicks: 0, position });

  it('flags a sustained decline and skips pages that merely bounced', () => {
    const pages = new Map<string, Bucket[]>([
      ['/blog/falling', [b(100), b(80), b(60), b(40)]],
      ['/blog/bouncing', [b(100), b(10), b(100), b(90)]],
    ]);
    const out = detectDecay(pages, { minImpressions: 30, minDrop: 0.3, includeNew: false });
    expect(out.map((p) => p.slug)).toEqual(['falling']);
    expect(out[0].impressionDrop).toBeCloseTo(0.6);
  });

  it('--include-new measures a ramped-then-fallen page from its first non-zero bucket', () => {
    const pages = new Map<string, Bucket[]>([['/blog/new', [b(0), b(0), b(100), b(60), b(20)]]]);
    expect(detectDecay(pages, { minImpressions: 30, minDrop: 0.3, includeNew: false })).toEqual([]);
    const out = detectDecay(pages, { minImpressions: 30, minDrop: 0.3, includeNew: true });
    expect(out).toHaveLength(1);
    expect(out[0].baselineIndex).toBe(2);
    expect(out[0].firstImpressions).toBe(100);
    expect(out[0].impressionDrop).toBeCloseTo(0.8);
  });
});
