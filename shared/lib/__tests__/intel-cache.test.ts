import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  clearIntelCache,
  getIntelCache,
  intelCacheKey,
  intelCachePath,
  setIntelCache,
  stableHash,
  withIntelCache,
} from '../intel-cache.js';

// The store path is resolved lazily on first use, so setting the override here
// (after the hoisted imports) is enough. Without it this suite used to run
// `DELETE FROM intel_cache` against data/intel-cache.db — the real store of paid
// Apify / Exa / Firecrawl / DataForSEO responses.
const TMP = mkdtempSync(join(tmpdir(), 'intel-cache-test-'));
process.env.INTEL_CACHE_DIR = TMP;

describe('intel-cache', () => {
  beforeEach(() => {
    clearIntelCache({ all: true });
  });

  afterAll(() => {
    rmSync(TMP, { recursive: true, force: true });
  });

  it('uses INTEL_CACHE_DIR rather than the repo data directory', () => {
    setIntelCache('apify', { probe: 1 }, { ok: true });
    expect(intelCachePath()).toBe(resolve(TMP, 'intel-cache.db'));
    expect(existsSync(join(TMP, 'intel-cache.db'))).toBe(true);
  });

  it('refuses to wipe the whole store without an explicit { all: true }', () => {
    expect(() => (clearIntelCache as unknown as () => number)()).toThrow(/all: true/);
    expect(() => clearIntelCache({} as never)).toThrow(/all: true/);
  });

  it('clears a single provider and leaves the others', () => {
    setIntelCache('apify', { q: 'a' }, { v: 'apify' });
    setIntelCache('exa', { q: 'a' }, { v: 'exa' });
    expect(clearIntelCache('apify')).toBe(1);
    expect(getIntelCache('apify', { q: 'a' })).toBeNull();
    expect(getIntelCache('exa', { q: 'a' })).toEqual({ v: 'exa' });
  });

  it('stableHash is order-independent for object keys', () => {
    expect(stableHash({ a: 1, b: 2 })).toBe(stableHash({ b: 2, a: 1 }));
    expect(stableHash({ a: 1 })).not.toBe(stableHash({ a: 2 }));
  });

  it('intelCacheKey namespaces by provider', () => {
    const a = intelCacheKey('apify', { x: 1 });
    const b = intelCacheKey('exa', { x: 1 });
    expect(a).not.toBe(b);
    expect(a.startsWith('apify:')).toBe(true);
  });

  it('round-trips set/get within TTL', () => {
    setIntelCache('apify', { actor: 'test', input: { q: 1 } }, { items: [1, 2, 3] });
    const hit = getIntelCache<{ items: number[] }>('apify', { actor: 'test', input: { q: 1 } });
    expect(hit).toEqual({ items: [1, 2, 3] });
  });

  it('force skips cache', () => {
    setIntelCache('exa', { query: 'hello' }, { results: ['old'] });
    expect(getIntelCache('exa', { query: 'hello' }, { force: true })).toBeNull();
  });

  it('withIntelCache only calls fetch once across two invocations', async () => {
    let calls = 0;
    const parts = { q: 'once' };
    const fetchFn = async () => {
      calls++;
      return { n: calls };
    };
    const a = await withIntelCache('firecrawl', parts, fetchFn);
    const b = await withIntelCache('firecrawl', parts, fetchFn);
    expect(a).toEqual({ n: 1 });
    expect(b).toEqual({ n: 1 });
    expect(calls).toBe(1);
  });

  it('withIntelCache force re-fetches', async () => {
    let calls = 0;
    const parts = { q: 'force-me' };
    const fetchFn = async () => {
      calls++;
      return { n: calls };
    };
    await withIntelCache('firecrawl', parts, fetchFn);
    const b = await withIntelCache('firecrawl', parts, fetchFn, { force: true });
    expect(b).toEqual({ n: 2 });
    expect(calls).toBe(2);
  });
});
