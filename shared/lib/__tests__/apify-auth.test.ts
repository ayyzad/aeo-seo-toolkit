import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { probeApifyToken, startActorRun } from '../apify.js';

describe('apify auth', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubEnv('APIFY_TOKEN', 'test-token');
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it('sends the token as a bearer header, never in the URL', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ data: { username: 'u' } }), { status: 200 }),
    );
    await probeApifyToken();
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).not.toContain('token=');
    expect(String(url)).not.toContain('test-token');
    expect(init.headers.Authorization).toBe('Bearer test-token');
  });

  it('keeps the JSON content type when starting a run', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ data: { id: 'r1' } }), { status: 201 }),
    );
    await startActorRun('apify/instagram-scraper', { a: 1 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://api.apify.com/v2/acts/apify%2Finstagram-scraper/runs');
    expect(init.headers).toEqual({
      Authorization: 'Bearer test-token',
      'Content-Type': 'application/json',
    });
  });
});
