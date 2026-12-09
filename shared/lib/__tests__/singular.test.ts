import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { optional } from '../../config.js';
import { fetchDataAvailability, fetchSingularReport, type SingularReportRequest } from '../singular.js';

const KEY = 'sk_test_do_not_print_me';
const REQ: SingularReportRequest = {
  startDate: '2026-09-01',
  endDate: '2026-09-22',
  dimensions: ['app', 'source'],
  metrics: ['tracker_installs'],
};

type Reply = { status: number; body: unknown } | Error;

/** Scripted fetch: replies in order, records every call. */
function scripted(replies: Reply[]) {
  const calls: Array<{ url: string; method?: string; body?: URLSearchParams; signal?: AbortSignal }> = [];
  const fetchImpl = async (url: string, init?: { method?: string; body?: URLSearchParams; signal?: AbortSignal }) => {
    calls.push({ url, method: init?.method, body: init?.body, signal: init?.signal });
    const next = replies.shift();
    if (!next) throw new Error('unexpected extra call');
    if (next instanceof Error) throw next;
    return { ok: next.status >= 200 && next.status < 300, status: next.status, json: async () => next.body };
  };
  return { fetchImpl, calls };
}

const ok = (value: unknown) => ({ status: 200, body: { status: 0, substatus: 0, value } });
const noSleep = async () => {};

describe('fetchSingularReport', () => {
  // Trigger config's one-shot .env load now, so a real key in a local .env
  // cannot refill SINGULAR_API_KEY after a test deletes it.
  beforeAll(() => void optional('SINGULAR_API_KEY', ''));
  const saved = process.env.SINGULAR_API_KEY;
  beforeEach(() => {
    process.env.SINGULAR_API_KEY = KEY;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.SINGULAR_API_KEY;
    else process.env.SINGULAR_API_KEY = saved;
  });

  it('creates, polls until DONE, downloads, and returns results', async () => {
    const { fetchImpl, calls } = scripted([
      ok({ report_id: 'r1' }),
      ok({ status: 'QUEUED' }),
      ok({ status: 'DONE', download_url: 'https://dl.example/r1.json' }),
      { status: 200, body: { results: [{ app: 'Brewline', tracker_installs: 4 }] } },
    ]);
    const rows = await fetchSingularReport(
      { ...REQ, cohortMetrics: ['abc'], cohortPeriods: ['7d'] },
      { fetchImpl, sleep: noSleep },
    );
    expect(rows).toEqual([{ app: 'Brewline', tracker_installs: 4 }]);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toMatch(/create_async_report\?api_key=/);
    expect(Object.fromEntries(calls[0].body!)).toMatchObject({
      dimensions: 'app,source',
      metrics: 'tracker_installs',
      cohort_metrics: 'abc',
      cohort_periods: '7d',
      format: 'json',
      time_breakdown: 'all',
    });
    expect(calls[1].url).toMatch(/get_report_status\?.*report_id=r1/);
    expect(calls[3].url).toBe('https://dl.example/r1.json');
  });

  it('refuses cohort metrics without a period instead of letting Singular 400', async () => {
    await expect(fetchSingularReport({ ...REQ, cohortMetrics: ['abc'] }, { fetchImpl: scripted([]).fetchImpl })).rejects.toThrow(
      /needs cohortPeriods/,
    );
  });

  it('treats status != 0 on HTTP 200 as an error, with Singular\'s reason', async () => {
    const { fetchImpl } = scripted([{ status: 200, body: { status: 1, value: { error: 'Invalid dimension: foo' } } }]);
    await expect(fetchSingularReport(REQ, { fetchImpl, sleep: noSleep })).rejects.toThrow(
      /create_async_report failed: Invalid dimension: foo/,
    );
  });

  it('retries 429 and 5xx with backoff, then succeeds', async () => {
    const waits: number[] = [];
    const { fetchImpl, calls } = scripted([
      { status: 429, body: {} },
      { status: 503, body: {} },
      ok({ report_id: 'r1' }),
      ok({ status: 'DONE', download_url: 'https://dl.example/r1.json' }),
      { status: 200, body: { results: [] } },
    ]);
    const rows = await fetchSingularReport(REQ, { fetchImpl, sleep: async (ms) => void waits.push(ms) });
    expect(rows).toEqual([]);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(3);
    expect(waits).toEqual([1000, 2000]);
  });

  it('does not retry a 4xx and surfaces the envelope reason', async () => {
    const { fetchImpl, calls } = scripted([{ status: 401, body: { status: 1, value: { error: 'Invalid API key' } } }]);
    await expect(fetchSingularReport(REQ, { fetchImpl, sleep: noSleep })).rejects.toThrow(/HTTP 401 \(Invalid API key\)/);
    expect(calls).toHaveLength(1);
  });

  it('gives up on an idempotent poll after the retry budget', async () => {
    const { fetchImpl } = scripted([ok({ report_id: 'r1' }), { status: 500, body: {} }, { status: 500, body: {} }, { status: 500, body: {} }]);
    await expect(fetchSingularReport(REQ, { fetchImpl, sleep: noSleep })).rejects.toThrow(/get_report_status failed: HTTP 500 after 3 attempt/);
  });

  it('does NOT retry the create on a 500 or a timeout: it may already be queued', async () => {
    const five = scripted([{ status: 500, body: {} }, ok({ report_id: 'dup' })]);
    await expect(fetchSingularReport(REQ, { fetchImpl: five.fetchImpl, sleep: noSleep })).rejects.toThrow(/create_async_report failed: HTTP 500/);
    expect(five.calls).toHaveLength(1);
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    const slow = scripted([timeout, ok({ report_id: 'dup' })]);
    await expect(fetchSingularReport(REQ, { fetchImpl: slow.fetchImpl, sleep: noSleep })).rejects.toThrow(/create_async_report failed: timed out/);
    expect(slow.calls).toHaveLength(1);
  });

  it('does retry a GET on a network error, and keeps the undici code (not the URL)', async () => {
    const reset = Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET' } });
    const { fetchImpl, calls } = scripted([ok({ report_id: 'r1' }), reset, reset, reset]);
    await expect(fetchSingularReport(REQ, { fetchImpl, sleep: noSleep })).rejects.toThrow(/network error \(UND_ERR_SOCKET\) after 3 attempt/);
    expect(calls).toHaveLength(4);
  });

  it('does not retry a 2xx whose body is not JSON', async () => {
    const calls: string[] = [];
    const fetchImpl = async (url: string) => {
      calls.push(url);
      return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } };
    };
    await expect(fetchSingularReport(REQ, { fetchImpl, sleep: noSleep })).rejects.toThrow(/body that is not JSON/);
    expect(calls).toHaveLength(1);
  });

  it('passes an abort signal on every request, so a hung socket cannot hang the run', async () => {
    const { fetchImpl, calls } = scripted([
      ok({ report_id: 'r1' }),
      ok({ status: 'DONE', download_url: 'https://dl.example/r1.json' }),
      { status: 200, body: { results: [] } },
    ]);
    await fetchSingularReport(REQ, { fetchImpl, sleep: noSleep });
    expect(calls.every((c) => c.signal instanceof AbortSignal)).toBe(true);
  });

  it('names a DONE report with no download_url instead of polling to the timeout', async () => {
    const { fetchImpl, calls } = scripted([ok({ report_id: 'r1' }), ok({ status: 'DONE' })]);
    await expect(fetchSingularReport(REQ, { fetchImpl, sleep: noSleep })).rejects.toThrow(/r1 is DONE but has no download_url/);
    expect(calls).toHaveLength(2);
  });

  it('adds a key hint on 401/403', async () => {
    const { fetchImpl } = scripted([{ status: 401, body: {} }]);
    await expect(fetchSingularReport(REQ, { fetchImpl, sleep: noSleep })).rejects.toThrow(/check SINGULAR_API_KEY/);
  });

  it('fails on a terminal report status instead of polling to the timeout', async () => {
    const { fetchImpl } = scripted([ok({ report_id: 'r1' }), ok({ status: 'FAILED' })]);
    await expect(fetchSingularReport(REQ, { fetchImpl, sleep: noSleep })).rejects.toThrow(/r1 ended FAILED/);
  });

  it('stops polling at the overall timeout', async () => {
    const replies: Reply[] = [ok({ report_id: 'r1' })];
    for (let i = 0; i < 50; i++) replies.push(ok({ status: 'IN_PROGRESS' }));
    const { fetchImpl, calls } = scripted(replies);
    // Deterministic on any runner: the deadline comfortably covers create, and
    // each poll sleep (pollMs 100 of a 250ms budget) pushes past it within a few polls.
    await expect(
      fetchSingularReport(REQ, { fetchImpl, timeoutMs: 250, pollMs: 100, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }),
    ).rejects.toThrow(/not ready after 0.25s/);
    expect(calls.length).toBeLessThan(10);
  });

  it('cuts a request short when the overall deadline has passed', async () => {
    const { fetchImpl, calls } = scripted([ok({ report_id: 'r1' })]);
    await expect(fetchSingularReport(REQ, { fetchImpl, timeoutMs: 0, sleep: noSleep })).rejects.toThrow(/overall deadline reached/);
    expect(calls).toHaveLength(0);
  });

  it('rejects a download without a results array', async () => {
    const { fetchImpl } = scripted([
      ok({ report_id: 'r1' }),
      ok({ status: 'DONE', download_url: 'https://dl.example/r1.json' }),
      { status: 200, body: { rows: [] } },
    ]);
    await expect(fetchSingularReport(REQ, { fetchImpl, sleep: noSleep })).rejects.toThrow(/no `results` array/);
  });

  it('never puts the API key in an error message, on any failure path', async () => {
    const paths: Reply[][] = [
      [new TypeError(`fetch failed: https://api.singular.net/x?api_key=${KEY}`), new TypeError('x'), new TypeError('x')],
      [{ status: 400, body: { status: 1, value: { error: 'bad' } } }],
      [{ status: 200, body: { status: 1 } }],
      [ok({ report_id: 'r1' }), { status: 500, body: {} }, { status: 500, body: {} }, { status: 500, body: {} }],
    ];
    for (const replies of paths) {
      const { fetchImpl } = scripted(replies);
      const err = (await fetchSingularReport(REQ, { fetchImpl, sleep: noSleep }).catch((e: Error) => e)) as Error;
      expect(err).toBeInstanceOf(Error);
      // message, stack AND cause: a future `{ cause: err }` would carry undici's URL.
      expect(String(err.message)).not.toContain(KEY);
      expect(String(err.stack)).not.toContain(KEY);
      expect(JSON.stringify(err.cause ?? null)).not.toContain(KEY);
    }
  });

  it('fails fast without a key', async () => {
    delete process.env.SINGULAR_API_KEY;
    await expect(fetchSingularReport(REQ, { fetchImpl: scripted([]).fetchImpl })).rejects.toThrow(/SINGULAR_API_KEY/);
  });
});

describe('fetchDataAvailability', () => {
  beforeAll(() => void optional('SINGULAR_API_KEY', ''));
  const saved = process.env.SINGULAR_API_KEY;
  beforeEach(() => {
    process.env.SINGULAR_API_KEY = KEY;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.SINGULAR_API_KEY;
    else process.env.SINGULAR_API_KEY = saved;
  });

  it('reads the live shape (2026-09-22) as fully processed', async () => {
    const { fetchImpl, calls } = scripted([ok({ is_all_data_available: true, data_sources: [] })]);
    expect(await fetchDataAvailability('2026-09-21', { fetchImpl, sleep: noSleep })).toEqual({ date: '2026-09-21', allAvailable: true, pending: [] });
    expect(calls[0].url).toMatch(/data_availability_status\?.*data_date=2026-09-21/);
  });

  it('names the pending sources, whatever shape they come in', async () => {
    const { fetchImpl } = scripted([ok({ is_all_data_available: false, data_sources: ['Facebook', { name: 'TikTok' }, { source: 'Apple' }] })]);
    expect(await fetchDataAvailability('2026-09-21', { fetchImpl, sleep: noSleep })).toEqual({
      date: '2026-09-21',
      allAvailable: false,
      pending: ['Facebook', 'TikTok', 'Apple'],
    });
  });

  it('treats a missing flag as NOT available, never as available', async () => {
    const { fetchImpl } = scripted([ok({})]);
    expect((await fetchDataAvailability('2026-09-21', { fetchImpl, sleep: noSleep })).allAvailable).toBe(false);
  });
});
