/**
 * Call-level cache for paid intel providers (Apify, Exa, Firecrawl).
 *
 * Snapshots under sites/{site}/*-snapshots/ store *normalized* command results.
 * This cache stores *raw provider responses* so re-runs skip re-spend when the
 * same actor input / search / URL was already paid for recently.
 *
 * Stored in data/intel-cache.db (gitignored via data/). Independent of per-site
 * pipeline DBs. Bypass with force: true on the provider call. INTEL_CACHE_DIR
 * relocates the store — the test suite sets it to a temp dir so `npm test` can
 * never touch the real paid responses again.
 */

import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import Database from 'better-sqlite3';

/** Resolved lazily so INTEL_CACHE_DIR can be set before the first call. */
function dataDir(): string {
  const override = process.env.INTEL_CACHE_DIR;
  return override ? resolve(override) : resolve(process.cwd(), 'data');
}

/** Absolute path of the SQLite store currently in use. */
export function intelCachePath(): string {
  return resolve(dataDir(), 'intel-cache.db');
}

export type IntelCacheProvider = 'apify' | 'exa' | 'firecrawl' | 'dataforseo' | 'alexandria';

/** Default TTLs (hours). Paid scrapes keep longer than free analytics pulls. */
export const INTEL_CACHE_TTL_HOURS: Record<IntelCacheProvider, number> = {
  apify: 24 * 7, // 7 days — actor runs are expensive
  exa: 24 * 7, // 7 days
  firecrawl: 24 * 7, // 7 days (mirrors scrape_cache)
  dataforseo: 24 * 7, // 7 days — Labs keyword/competitor pulls
  alexandria: 24 * 7, // 7 days — every provider call through Firecrawl's library
};

let _db: Database.Database | null = null;

function getIntelDb(): Database.Database {
  if (_db) return _db;
  mkdirSync(dataDir(), { recursive: true });
  const db = new Database(intelCachePath());
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS intel_cache (
      cache_key TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_intel_cache_provider ON intel_cache(provider);
  `);
  _db = db;
  return db;
}

/** Stable SHA-256 hex of a JSON-serializable value (sorted object keys). */
export function stableHash(value: unknown): string {
  const canonical = JSON.stringify(value, (_key, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const obj = v as Record<string, unknown>;
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(obj).sort()) sorted[k] = obj[k];
      return sorted;
    }
    return v;
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export function intelCacheKey(provider: IntelCacheProvider, parts: unknown): string {
  return `${provider}:${stableHash(parts)}`;
}

function safeParse(text: string | null | undefined): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function getIntelCache<T = unknown>(
  provider: IntelCacheProvider,
  parts: unknown,
  opts: { ttlHours?: number; force?: boolean } = {},
): T | null {
  if (opts.force) return null;
  const ttl = opts.ttlHours ?? INTEL_CACHE_TTL_HOURS[provider];
  const key = intelCacheKey(provider, parts);
  const row = getIntelDb()
    .prepare(
      `SELECT data FROM intel_cache
       WHERE cache_key = ?
         AND created_at > datetime('now', ?)`,
    )
    .get(key, `-${ttl} hours`) as { data: string } | undefined;
  if (!row) return null;
  return safeParse(row.data) as T | null;
}

export function setIntelCache(
  provider: IntelCacheProvider,
  parts: unknown,
  data: unknown,
): void {
  const key = intelCacheKey(provider, parts);
  getIntelDb()
    .prepare(
      `INSERT OR REPLACE INTO intel_cache (cache_key, provider, data, created_at)
       VALUES (?, ?, ?, datetime('now'))`,
    )
    .run(key, provider, JSON.stringify(data));
}

/** Marker stored when a paid call legitimately returned nothing (e.g. an unscrapable page). */
const EMPTY_SENTINEL = '__intelCacheEmpty';
/** Empties are re-tried sooner than real results. */
const EMPTY_TTL_HOURS = 24;

function isEmptySentinel(v: unknown): boolean {
  return !!v && typeof v === 'object' && (v as Record<string, unknown>)[EMPTY_SENTINEL] === true;
}

/**
 * Wrap a paid call: return cache hit or invoke fetchFn and store.
 *
 * - A thrown error is never cached (the caller decides what to do).
 * - `null`/`undefined` results are cached as a short-lived sentinel and come
 *   back as `null` on hit — an unscrapable URL used to be stored as the string
 *   "null", read back as a miss, and re-paid on every run.
 * - `cacheIf` lets callers refuse to cache results that merely look empty
 *   (an Apify run that returned zero items is more likely transient than final).
 */
export async function withIntelCache<T>(
  provider: IntelCacheProvider,
  parts: unknown,
  fetchFn: () => Promise<T>,
  opts: {
    ttlHours?: number;
    force?: boolean;
    onHit?: () => void;
    onMiss?: () => void;
    cacheIf?: (value: T) => boolean;
    emptyTtlHours?: number;
  } = {},
): Promise<T> {
  const cached = getIntelCache<T>(provider, parts, opts);
  if (cached !== null && cached !== undefined) {
    if (isEmptySentinel(cached)) {
      // Sentinel honours its own (shorter) TTL.
      const fresher = getIntelCache<T>(provider, parts, { ...opts, ttlHours: opts.emptyTtlHours ?? EMPTY_TTL_HOURS });
      if (fresher !== null && fresher !== undefined) {
        opts.onHit?.();
        return null as T;
      }
    } else {
      opts.onHit?.();
      return cached;
    }
  }
  opts.onMiss?.();
  const fresh = await fetchFn();
  try {
    if (fresh === null || fresh === undefined) {
      setIntelCache(provider, parts, { [EMPTY_SENTINEL]: true, at: new Date().toISOString() });
    } else if (!opts.cacheIf || opts.cacheIf(fresh)) {
      setIntelCache(provider, parts, fresh);
    }
  } catch {
    // Cache write must never break the scrape path
  }
  return fresh;
}

export type IntelCacheClearScope = IntelCacheProvider | { all: true };

/**
 * Delete cached paid responses. A provider name clears that provider only; the
 * whole store requires an explicit `{ all: true }`. An argument-less call used
 * to wipe every paid response on disk — which is how the test suite emptied the
 * real cache — so it now throws.
 */
export function clearIntelCache(scope: IntelCacheClearScope): number {
  const db = getIntelDb();
  if (typeof scope === 'string') {
    return db.prepare(`DELETE FROM intel_cache WHERE provider = ?`).run(scope).changes;
  }
  if (scope && typeof scope === 'object' && scope.all === true) {
    return db.prepare(`DELETE FROM intel_cache`).run().changes;
  }
  throw new Error(
    'clearIntelCache: pass a provider name, or { all: true } to delete every cached paid response',
  );
}
