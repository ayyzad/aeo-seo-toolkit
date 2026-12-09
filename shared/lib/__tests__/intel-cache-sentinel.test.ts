import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearIntelCache, getIntelCache, withIntelCache } from '../intel-cache.js';

process.env.INTEL_CACHE_DIR = process.env.INTEL_CACHE_DIR || mkdtempSync(join(tmpdir(), 'intel-cache-sentinel-'));

describe('withIntelCache edge cases', () => {
  beforeEach(() => clearIntelCache({ all: true }));

  it('does not cache a thrown error', async () => {
    let calls = 0;
    const fn = async () => {
      calls++;
      if (calls === 1) throw new Error('outage');
      return { ok: true };
    };
    await expect(withIntelCache('exa', { q: 'err' }, fn)).rejects.toThrow('outage');
    expect(await withIntelCache('exa', { q: 'err' }, fn)).toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it('caches a null result as a sentinel and returns null on hit without re-fetching', async () => {
    let calls = 0;
    const fn = async () => {
      calls++;
      return null as { url: string } | null;
    };
    expect(await withIntelCache('firecrawl', { url: 'x' }, fn)).toBeNull();
    expect(await withIntelCache('firecrawl', { url: 'x' }, fn)).toBeNull();
    expect(calls).toBe(1);
    // the raw row is the sentinel, not the string "null"
    expect(getIntelCache('firecrawl', { url: 'x' })).toMatchObject({ __intelCacheEmpty: true });
  });

  it('honours cacheIf so empty Apify runs are re-tried', async () => {
    let calls = 0;
    const fn = async () => {
      calls++;
      return { items: calls === 1 ? [] : [1] };
    };
    const cacheIf = (v: { items: number[] }) => v.items.length > 0;
    expect(await withIntelCache('apify', { a: 1 }, fn, { cacheIf })).toEqual({ items: [] });
    expect(await withIntelCache('apify', { a: 1 }, fn, { cacheIf })).toEqual({ items: [1] });
    expect(await withIntelCache('apify', { a: 1 }, fn, { cacheIf })).toEqual({ items: [1] });
    expect(calls).toBe(2);
  });
});
