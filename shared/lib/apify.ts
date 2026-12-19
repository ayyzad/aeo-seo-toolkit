/**
 * Apify API client — run actors and fetch dataset items.
 * Used for organic social, Reddit, and competitive ad-library scrapes.
 *
 * Raw dataset results are cached in data/intel-cache.db (default 7d TTL)
 * so re-runs with the same actor+input do not re-spend. Pass force: true
 * to bypass.
 *
 * Docs: https://docs.apify.com/api/v2
 */

import { optional, required } from '../config.js';
import { withIntelCache } from './intel-cache.js';

const APIFY_BASE = 'https://api.apify.com/v2';

export function isApifyConfigured(): boolean {
  return !!optional('APIFY_TOKEN', '');
}

function token(): string {
  return required('APIFY_TOKEN');
}

/**
 * Bearer header rather than a `token=` query, so the key never sits in a URL
 * (logs, proxies, error text). Account tokens and x402 prepaid tokens both
 * work this way; prepaid tokens are documented for the header only.
 */
function authHeaders(): Record<string, string> {
  return { Authorization: `Bearer ${token()}` };
}

export interface ApifyRun {
  id: string;
  actId: string;
  status: string;
  defaultDatasetId: string;
  startedAt?: string;
  finishedAt?: string;
  statusMessage?: string;
}

/**
 * Start an actor run. actorId is "username/actor-name" or bare id.
 */
export async function startActorRun(
  actorId: string,
  input: Record<string, unknown>,
): Promise<ApifyRun> {
  const encoded = encodeURIComponent(actorId);
  const res = await fetch(`${APIFY_BASE}/acts/${encoded}/runs`, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Apify start run failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const json = (await res.json()) as { data: ApifyRun };
  return json.data;
}

export async function getActorRun(runId: string): Promise<ApifyRun> {
  const res = await fetch(`${APIFY_BASE}/actor-runs/${runId}`, { headers: authHeaders() });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Apify get run failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const json = (await res.json()) as { data: ApifyRun };
  return json.data;
}

/**
 * Poll until SUCCEEDED / FAILED / ABORTED / TIMED-OUT.
 */
export async function waitForRun(
  runId: string,
  opts: { timeoutMs?: number; pollMs?: number } = {},
): Promise<ApifyRun> {
  const timeoutMs = opts.timeoutMs ?? 10 * 60 * 1000;
  const pollMs = opts.pollMs ?? 3000;
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    const run = await getActorRun(runId);
    if (['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'].includes(run.status)) {
      return run;
    }
    await sleep(pollMs);
  }
  throw new Error(`Apify run ${runId} timed out after ${timeoutMs}ms`);
}

/**
 * Fetch all items from a dataset (paginated).
 */
export async function fetchDatasetItems<T = Record<string, unknown>>(
  datasetId: string,
  opts: { limit?: number } = {},
): Promise<T[]> {
  const limit = opts.limit ?? 1000;
  const items: T[] = [];
  let offset = 0;

  while (true) {
    const url =
      `${APIFY_BASE}/datasets/${datasetId}/items?` +
      `format=json&clean=true&limit=${Math.min(250, limit - items.length)}&offset=${offset}`;
    const res = await fetch(url, { headers: authHeaders() });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Apify dataset fetch failed (${res.status}): ${body.slice(0, 300)}`);
    }
    const batch = (await res.json()) as T[];
    if (!Array.isArray(batch) || batch.length === 0) break;
    items.push(...batch);
    offset += batch.length;
    if (items.length >= limit || batch.length < 250) break;
  }

  return items.slice(0, limit);
}

export interface RunActorOptions {
  timeoutMs?: number;
  itemLimit?: number;
  /** Bypass intel-cache and always start a new actor run */
  force?: boolean;
  /** Cache TTL override (hours). Default 7 days. */
  cacheTtlHours?: number;
  /** Log cache hit/miss (CLI verbose) */
  verbose?: boolean;
}

/**
 * Run actor to completion and return dataset items.
 * Results are keyed by actorId + input + itemLimit (7d TTL by default).
 */
export async function runActorAndGetItems<T = Record<string, unknown>>(
  actorId: string,
  input: Record<string, unknown>,
  opts: RunActorOptions = {},
): Promise<{ run: ApifyRun; items: T[]; fromCache?: boolean }> {
  const itemLimit = opts.itemLimit ?? 100;
  const cacheParts = { actorId, input, itemLimit };

  let fromCache = false;
  const payload = await withIntelCache(
    'apify',
    cacheParts,
    async () => {
      const started = await startActorRun(actorId, input);
      const run = await waitForRun(started.id, { timeoutMs: opts.timeoutMs });
      if (run.status !== 'SUCCEEDED') {
        throw new Error(
          `Apify actor ${actorId} ended with status ${run.status}` +
            (run.statusMessage ? `: ${run.statusMessage}` : ''),
        );
      }
      const items = await fetchDatasetItems<T>(run.defaultDatasetId, {
        limit: itemLimit,
      });
      // Store a serializable slice (run metadata + items)
      return {
        run: {
          id: run.id,
          actId: run.actId,
          status: run.status,
          defaultDatasetId: run.defaultDatasetId,
          startedAt: run.startedAt,
          finishedAt: run.finishedAt,
        } satisfies ApifyRun,
        items,
      };
    },
    {
      force: opts.force,
      ttlHours: opts.cacheTtlHours,
      // A run that returned nothing is more likely transient than final — don't
      // make it "free" for seven days.
      cacheIf: (p) => Array.isArray(p.items) && p.items.length > 0,
      onHit: () => {
        fromCache = true;
        if (opts.verbose) {
          console.log(`    [cache hit] Apify ${actorId}`);
        }
      },
      onMiss: () => {
        if (opts.verbose) {
          console.log(`    [cache miss] Apify ${actorId} — starting run…`);
        }
      },
    },
  );

  return {
    run: payload.run as ApifyRun,
    items: payload.items as T[],
    fromCache,
  };
}

/** Lightweight probe: list user info / validate token */
export async function probeApifyToken(): Promise<{ username?: string }> {
  const res = await fetch(`${APIFY_BASE}/users/me`, { headers: authHeaders() });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Apify token invalid (${res.status}): ${body.slice(0, 200)}`);
  }
  const json = (await res.json()) as { data?: { username?: string } };
  return { username: json.data?.username };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
