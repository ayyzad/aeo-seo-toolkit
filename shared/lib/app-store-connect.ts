/**
 * App Store Connect API — Analytics Reports, read side.
 *
 *   GET /v1/apps/{id}/analyticsReportRequests            → the app's report requests (we use the ONGOING one)
 *   GET /v1/analyticsReportRequests/{id}/reports         → ~150 report definitions (name, category)
 *   GET /v1/analyticsReports/{id}/instances?filter[granularity]=DAILY → one instance per processing date
 *   GET /v1/analyticsReportInstances/{id}/segments       → pre-signed URLs to gzipped TSV
 *
 * Auth is an ES256 JWT signed with the team key (ASC_KEY_ID + ASC_ISSUER_ID +
 * the .p8 at ASC_PRIVATE_KEY_PATH), 20 minutes max. A key only authenticates
 * with the ID in its own file name (AuthKey_<KEY_ID>.p8) — a mismatch is a 401.
 *
 * Segment URLs are pre-signed: they are fetched WITHOUT the Authorization
 * header (sending it to the storage host is at best ignored, at worst refused).
 *
 * Read-only by design: the ONGOING request is created once, by hand (see
 * docs/sources/conversion-connectors.md). This module never POSTs, so a run cannot open a second
 * request or change anything on the account.
 */

import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { optional } from '../config.js';

const BASE = 'https://api.appstoreconnect.apple.com';

/** OPTIONAL connector: configured when the team key is in .env and an app id is known (site config or ASC_APP_ID). */
export function isAscConfigured(appId?: string): boolean {
  return ['ASC_ISSUER_ID', 'ASC_KEY_ID', 'ASC_PRIVATE_KEY_PATH'].every((k) => Boolean(optional(k, ''))) && Boolean(appId || optional('ASC_APP_ID', ''));
}

type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; arrayBuffer(): Promise<ArrayBuffer> }>;

export interface AscOptions {
  requestTimeoutMs?: number;
  /** Extra attempts on 429 / 5xx / network error (every call here is a GET). */
  retries?: number;
  onEvent?: (e: { step: string; attempt: number; ms: number; outcome: string }) => void;
  /** Injected in tests. */
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  /** Injected in tests; defaults to the env-configured key. */
  credentials?: { issuerId: string; keyId: string; key: KeyObject };
}

export class AscError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

export function ascToken(c: { issuerId: string; keyId: string; key: KeyObject }, nowSec = Math.floor(Date.now() / 1000)): string {
  const head = b64({ alg: 'ES256', kid: c.keyId, typ: 'JWT' });
  const body = b64({ iss: c.issuerId, iat: nowSec, exp: nowSec + 19 * 60, aud: 'appstoreconnect-v1' });
  // JWS wants the raw r||s signature, not DER.
  const sig = sign('sha256', Buffer.from(`${head}.${body}`), { key: c.key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `${head}.${body}.${sig}`;
}

function envCredentials() {
  const path = optional('ASC_PRIVATE_KEY_PATH', '');
  if (!path) throw new AscError('ASC_PRIVATE_KEY_PATH is not set');
  let pem: Buffer;
  try {
    pem = readFileSync(path.replace(/^~/, process.env.HOME ?? '~'));
  } catch {
    throw new AscError(`ASC_PRIVATE_KEY_PATH does not point at a readable .p8 (${path})`);
  }
  return { issuerId: optional('ASC_ISSUER_ID', ''), keyId: optional('ASC_KEY_ID', ''), key: createPrivateKey(pem) };
}

export class AppStoreConnect {
  private readonly doFetch: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly creds: { issuerId: string; keyId: string; key: KeyObject };
  private token: { value: string; until: number } | null = null;

  constructor(private readonly o: AscOptions = {}) {
    this.doFetch = o.fetchImpl ?? (fetch as unknown as FetchLike);
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.creds = o.credentials ?? envCredentials();
  }

  private bearer(): string {
    const now = Math.floor(Date.now() / 1000);
    if (!this.token || this.token.until <= now) {
      this.token = { value: ascToken(this.creds, now), until: now + 15 * 60 };
    }
    return this.token.value;
  }

  private async get(url: string, step: string, opts: { auth: boolean; binary?: boolean }): Promise<unknown> {
    const timeout = this.o.requestTimeoutMs ?? 30_000;
    const retries = this.o.retries ?? 2;
    for (let attempt = 0; ; attempt++) {
      const t0 = Date.now();
      const emit = (outcome: string) => this.o.onEvent?.({ step, attempt: attempt + 1, ms: Date.now() - t0, outcome });
      let res: Awaited<ReturnType<FetchLike>>;
      try {
        res = await this.doFetch(url, {
          headers: opts.auth ? { Authorization: `Bearer ${this.bearer()}` } : {},
          signal: AbortSignal.timeout(timeout),
        });
      } catch (err: any) {
        const why = err?.name === 'TimeoutError' ? `timed out after ${timeout / 1000}s` : 'network error';
        emit(why);
        if (attempt >= retries) throw new AscError(`App Store Connect ${step} failed: ${why}`);
        await this.sleep(1_000 * 2 ** attempt);
        continue;
      }
      emit(`HTTP ${res.status}`);
      if (res.ok) return opts.binary ? Buffer.from(await res.arrayBuffer()) : res.json();
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        await this.sleep(1_000 * 2 ** attempt);
        continue;
      }
      let detail = '';
      try {
        const body = (await res.json()) as { errors?: Array<{ detail?: string }> };
        detail = body.errors?.[0]?.detail ?? '';
      } catch {
        /* not JSON (storage host) */
      }
      const hint =
        res.status === 401
          ? ' (ASC_KEY_ID must be the ID in the .p8 file name; ASC_ISSUER_ID is on the Team Keys page)'
          : res.status === 403
            ? ' (the key role cannot read analytics — Admin, or Sales and Reports)'
            : '';
      throw new AscError(`App Store Connect ${step} failed: HTTP ${res.status}${detail ? ` (${detail.slice(0, 160)})` : ''}${hint}`, res.status);
    }
  }

  /** Follows `links.next` so callers always see the whole collection. */
  private async all<T>(path: string, step: string): Promise<T[]> {
    const out: T[] = [];
    let url: string | undefined = `${BASE}${path}`;
    while (url) {
      const page = (await this.get(url, step, { auth: true })) as { data?: T[]; links?: { next?: string } };
      out.push(...(page.data ?? []));
      url = page.links?.next;
    }
    return out;
  }

  async app(appId: string): Promise<{ name: string; bundleId: string }> {
    const r = (await this.get(`${BASE}/v1/apps/${appId}?fields[apps]=name,bundleId`, 'app', { auth: true })) as {
      data: { attributes: { name: string; bundleId: string } };
    };
    return r.data.attributes;
  }

  /**
   * The app's report request of one access type. ONGOING delivers daily data
   * from the day it was created onward; ONE_TIME_SNAPSHOT backfills history
   * (from 2024-01-01). They are read separately, never merged: the same day can
   * appear in both, and summing them would double it.
   */
  async requestId(appId: string, accessType: 'ONGOING' | 'ONE_TIME_SNAPSHOT' = 'ONGOING'): Promise<string | null> {
    const reqs = await this.all<{ id: string; attributes: { accessType: string; stoppedDueToInactivity?: boolean } }>(
      `/v1/apps/${appId}/analyticsReportRequests?limit=50`,
      'report requests',
    );
    return reqs.find((r) => r.attributes.accessType === accessType && !r.attributes.stoppedDueToInactivity)?.id ?? null;
  }

  async ongoingRequestId(appId: string): Promise<string | null> {
    return this.requestId(appId, 'ONGOING');
  }

  async reports(requestId: string): Promise<Array<{ id: string; name: string; category: string }>> {
    const rows = await this.all<{ id: string; attributes: { name: string; category: string } }>(
      `/v1/analyticsReportRequests/${requestId}/reports?limit=200`,
      'reports',
    );
    return rows.map((r) => ({ id: r.id, name: r.attributes.name, category: r.attributes.category }));
  }

  async dailyInstances(reportId: string): Promise<Array<{ id: string; processingDate: string }>> {
    const rows = await this.all<{ id: string; attributes: { processingDate: string } }>(
      `/v1/analyticsReports/${reportId}/instances?filter[granularity]=DAILY&limit=200`,
      'instances',
    );
    return rows.map((r) => ({ id: r.id, processingDate: r.attributes.processingDate }));
  }

  /** Every segment of an instance, downloaded and gunzipped into TSV text. */
  async instanceText(instanceId: string): Promise<string[]> {
    const segs = await this.all<{ attributes: { url: string } }>(`/v1/analyticsReportInstances/${instanceId}/segments`, 'segments');
    const out: string[] = [];
    for (const s of segs) {
      const gz = (await this.get(s.attributes.url, 'segment download', { auth: false, binary: true })) as Buffer;
      out.push(gunzipSync(gz).toString('utf-8'));
    }
    return out;
  }
}

/** Doctor probe: the key authenticates and can see the app. */
export async function probeAppStoreConnect(appId: string = optional('ASC_APP_ID', '')): Promise<{ name: string; ongoingRequest: boolean }> {
  const asc = new AppStoreConnect({ retries: 0 });
  const app = await asc.app(appId);
  return { name: app.name, ongoingRequest: Boolean(await asc.ongoingRequestId(appId)) };
}
