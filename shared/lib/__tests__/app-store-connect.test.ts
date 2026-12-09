import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, verify } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { AppStoreConnect, ascToken } from '../app-store-connect.js';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const credentials = { issuerId: 'issuer-1', keyId: 'KEY1234567', key: privateKey };

type Call = { url: string; headers: Record<string, string> };

function fakeFetch(routes: Record<string, { status?: number; json?: unknown; gz?: string }>) {
  const calls: Call[] = [];
  const impl = async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, headers: init?.headers ?? {} });
    const r = Object.entries(routes).find(([k]) => url.includes(k))?.[1];
    if (!r) throw new Error(`unexpected ${url}`);
    const status = r.status ?? 200;
    return {
      ok: status < 400,
      status,
      json: async () => r.json ?? {},
      arrayBuffer: async () => {
        const b = gzipSync(r.gz ?? '');
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      },
    };
  };
  return { impl, calls };
}

describe('ascToken', () => {
  it('is an ES256 JWT for the App Store Connect audience that verifies with the public key', () => {
    const tok = ascToken(credentials, 1_000_000);
    const [h, p, s] = tok.split('.');
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'ES256', kid: 'KEY1234567', typ: 'JWT' });
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
    expect(payload).toMatchObject({ iss: 'issuer-1', aud: 'appstoreconnect-v1', iat: 1_000_000 });
    expect(payload.exp - payload.iat).toBeLessThanOrEqual(20 * 60);
    const ok = verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
    expect(ok).toBe(true);
  });
});

describe('AppStoreConnect', () => {
  it('follows pagination and picks the active ONGOING request', async () => {
    const { impl } = fakeFetch({
      'analyticsReportRequests?limit=50': {
        json: {
          data: [{ id: 'old', attributes: { accessType: 'ONGOING', stoppedDueToInactivity: true } }],
          links: { next: 'https://api.appstoreconnect.apple.com/v1/apps/1/analyticsReportRequests?cursor=2' },
        },
      },
      'cursor=2': {
        json: {
          data: [
            { id: 'snap', attributes: { accessType: 'ONE_TIME_SNAPSHOT' } },
            { id: 'live', attributes: { accessType: 'ONGOING', stoppedDueToInactivity: false } },
          ],
        },
      },
    });
    const asc = new AppStoreConnect({ credentials, fetchImpl: impl, sleep: async () => {} });
    expect(await asc.ongoingRequestId('1')).toBe('live');
  });

  it('downloads segments without sending the bearer token to the storage host, and gunzips them', async () => {
    const { impl, calls } = fakeFetch({
      '/segments': { json: { data: [{ attributes: { url: 'https://storage.example/seg1?sig=x' } }] } },
      'storage.example': { gz: 'Date\tCounts\n2026-09-25\t3' },
    });
    const asc = new AppStoreConnect({ credentials, fetchImpl: impl, sleep: async () => {} });
    expect(await asc.instanceText('inst-1')).toEqual(['Date\tCounts\n2026-09-25\t3']);
    expect(calls[0].headers.Authorization).toMatch(/^Bearer /);
    expect(calls[1].headers.Authorization).toBeUndefined();
  });

  it('retries a 503 and explains a 401', async () => {
    let n = 0;
    const impl = async () => {
      n++;
      const status = n === 1 ? 503 : 401;
      return { ok: false, status, json: async () => ({ errors: [{ detail: 'bad token' }] }), arrayBuffer: async () => new ArrayBuffer(0) };
    };
    const asc = new AppStoreConnect({ credentials, fetchImpl: impl, sleep: async () => {}, retries: 2 });
    await expect(asc.app('1')).rejects.toThrow(/HTTP 401 \(bad token\).*ID in the \.p8 file name/);
    expect(n).toBe(2);
  });
});
