/**
 * Singular Reporting API v2.0, async flavour: create a report, poll its status,
 * download the JSON. The synchronous `/reporting` endpoint times out on anything
 * but tiny windows, so it is not used.
 *
 *   POST /create_async_report?api_key=…   form fields → { value: { report_id } }
 *   GET  /get_report_status?api_key=…&report_id=…      → { value: { status, download_url } }
 *   GET  download_url                                   → { results: [ {dimension/metric: value} ] }
 *
 * Every envelope is `{ status, substatus, value }`; `status !== 0` is an error
 * even on HTTP 200, so it is checked on every call.
 *
 * The key travels as a query parameter (Singular's only option). Error messages
 * are built from the response body, never from the request URL, so a failed
 * call cannot print the key.
 */

import { optional } from '../config.js';

const BASE = 'https://api.singular.net/api/v2.0';

export function isSingularConfigured(): boolean {
  return Boolean(optional('SINGULAR_API_KEY', ''));
}

export interface SingularReportRequest {
  startDate: string;
  endDate: string;
  dimensions: string[];
  metrics: string[];
  /** Cohort metric ids (custom events are opaque hex ids in Singular). */
  cohortMetrics?: string[];
  /** e.g. ['7d']. Required by Singular whenever cohortMetrics is set. */
  cohortPeriods?: string[];
  timeBreakdown?: 'all' | 'day';
}

export type SingularRow = Record<string, unknown>;

interface Envelope<T> {
  status?: number;
  substatus?: number;
  value?: T & { error?: string };
  message?: string;
}

type FetchLike = (
  url: string,
  init?: { method?: string; body?: URLSearchParams; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface FetchReportOptions {
  /** Whole report, create → download. */
  timeoutMs?: number;
  /** One HTTP request. */
  requestTimeoutMs?: number;
  pollMs?: number;
  /** Extra attempts on 429 / 5xx / network error, with exponential backoff. */
  retries?: number;
  /** Observability hook: one call per HTTP attempt and per report lifecycle step. Never carries the key. */
  onEvent?: (e: SingularEvent) => void;
  /** Injected in tests. */
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

export type SingularEvent =
  | { kind: 'http'; step: string; attempt: number; ms: number; outcome: string }
  | { kind: 'report'; reportId: string; status: string; ms: number };

/**
 * Which failures are worth another attempt.
 *
 * A GET (status poll, download, availability) is idempotent: 429, any 5xx, a
 * timeout or a dropped connection are all retried. The POST that CREATES a
 * report is not: after a timeout or a 500, Singular may already have queued it,
 * and a retry queues a duplicate on the account's shared report queue. It is
 * retried only on 429 and 503, the two answers that mean "not accepted".
 */
function retryableStatus(status: number, idempotent: boolean): boolean {
  if (status === 429 || status === 503) return true;
  return idempotent && status >= 500;
}

/** A failure message that can never carry the URL (it holds the key): name, and the undici code if any. */
function describeTransportError(err: unknown, requestTimeoutMs: number): string {
  const e = err as { name?: string; cause?: { code?: unknown } } | null;
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return `timed out after ${requestTimeoutMs / 1000}s`;
  const code = typeof e?.cause?.code === 'string' ? e.cause.code : null;
  return `network error${code ? ` (${code})` : ''}`;
}

class SingularRequestError extends Error {}

interface HttpOptions {
  requestTimeoutMs: number;
  retries: number;
  sleep: (ms: number) => Promise<void>;
  onEvent?: (e: SingularEvent) => void;
  /** Absolute epoch ms after which no new attempt starts and in-flight ones are cut short. */
  deadline?: number;
}

async function requestJson(
  doFetch: FetchLike,
  url: string,
  init: { method?: string; body?: URLSearchParams },
  step: string,
  o: HttpOptions,
): Promise<unknown> {
  const idempotent = (init.method ?? 'GET') === 'GET';
  for (let attempt = 0; ; attempt++) {
    let failure: string;
    let retry: boolean;
    const t0 = Date.now();
    const emit = (outcome: string) =>
      o.onEvent?.({ kind: 'http', step, attempt: attempt + 1, ms: Date.now() - t0, outcome });
    const remaining = o.deadline ? o.deadline - Date.now() : Infinity;
    if (remaining <= 0) throw new SingularRequestError(`Singular ${step} failed: overall deadline reached`);
    const budget = Math.min(o.requestTimeoutMs, remaining);
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await doFetch(url, { ...init, signal: AbortSignal.timeout(budget) });
    } catch (err: unknown) {
      failure = describeTransportError(err, budget);
      emit(failure);
      // A create that timed out may have been accepted: do not queue a second one.
      retry = idempotent;
      if (!retry || attempt >= o.retries) {
        throw new SingularRequestError(`Singular ${step} failed: ${failure} after ${attempt + 1} attempt(s)`);
      }
      await o.sleep(1_000 * 2 ** attempt);
      continue;
    }
    emit(`HTTP ${res.status}`);
    if (res.ok) {
      try {
        return await res.json();
      } catch {
        // A 2xx that is not JSON is not a transient fault; retrying a create would duplicate it.
        throw new SingularRequestError(`Singular ${step} failed: HTTP ${res.status} with a body that is not JSON`);
      }
    }
    failure = `HTTP ${res.status}`;
    retry = retryableStatus(res.status, idempotent);
    if (!retry || attempt >= o.retries) {
      // Singular puts the reason in the envelope even on a 4xx; surface it.
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        /* not JSON */
      }
      const env = body as Envelope<unknown> | null;
      const why = env?.value?.error ?? env?.message;
      const hint = res.status === 401 || res.status === 403 ? ' (check SINGULAR_API_KEY: Singular → Developer Tools → Reporting API key)' : '';
      throw new SingularRequestError(
        `Singular ${step} failed: ${failure}${why ? ` (${why})` : ''}${hint}${retry ? ` after ${attempt + 1} attempt(s)` : ''}`,
      );
    }
    await o.sleep(1_000 * 2 ** attempt);
  }
}

function unwrap<T>(body: unknown, step: string): T {
  const env = body as Envelope<T>;
  if (env?.status !== 0 || !env.value) {
    const why = env?.value?.error ?? env?.message ?? `status ${String(env?.status)}`;
    throw new Error(`Singular ${step} failed: ${why}`);
  }
  return env.value;
}

export async function fetchSingularReport(
  req: SingularReportRequest,
  opts: FetchReportOptions = {},
): Promise<SingularRow[]> {
  const apiKey = optional('SINGULAR_API_KEY', '');
  if (!apiKey) throw new Error('SINGULAR_API_KEY is not set');
  const doFetch = opts.fetchImpl ?? (fetch as unknown as FetchLike);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  const pollMs = opts.pollMs ?? 3_000;
  const started = Date.now();
  // One hard bound for the whole report: create, every poll, and the download.
  const deadline = started + timeoutMs;
  const http: HttpOptions = {
    requestTimeoutMs: opts.requestTimeoutMs ?? 30_000,
    retries: opts.retries ?? 2,
    sleep,
    onEvent: opts.onEvent,
    deadline,
  };
  const auth = new URLSearchParams({ api_key: apiKey });

  const form = new URLSearchParams({
    start_date: req.startDate,
    end_date: req.endDate,
    dimensions: req.dimensions.join(','),
    metrics: req.metrics.join(','),
    time_breakdown: req.timeBreakdown ?? 'all',
    format: 'json',
  });
  if (req.cohortMetrics?.length) {
    if (!req.cohortPeriods?.length) throw new Error('Singular: cohortMetrics needs cohortPeriods');
    form.set('cohort_metrics', req.cohortMetrics.join(','));
    form.set('cohort_periods', req.cohortPeriods.join(','));
  }

  const created = await requestJson(
    doFetch,
    `${BASE}/create_async_report?${auth}`,
    { method: 'POST', body: form },
    'create_async_report',
    http,
  );
  const { report_id: reportId } = unwrap<{ report_id: string }>(created, 'create_async_report');

  let downloadUrl = '';
  for (;;) {
    const q = new URLSearchParams({ api_key: apiKey, report_id: reportId });
    const polled = await requestJson(doFetch, `${BASE}/get_report_status?${q}`, {}, 'get_report_status', http);
    const status = unwrap<{ status: string; download_url?: string }>(polled, 'get_report_status');
    opts.onEvent?.({ kind: 'report', reportId, status: status.status, ms: Date.now() - started });
    if (status.status === 'DONE') {
      if (!status.download_url) throw new Error(`Singular report ${reportId} is DONE but has no download_url`);
      downloadUrl = status.download_url;
      break;
    }
    // Undocumented terminal failure names; anything else is still in progress.
    if (/FAIL|ERROR|CANCEL/i.test(status.status)) throw new Error(`Singular report ${reportId} ended ${status.status}`);
    if (Date.now() + pollMs > deadline) throw new Error(`Singular report ${reportId} not ready after ${timeoutMs / 1000}s`);
    await sleep(pollMs);
  }

  const body = (await requestJson(doFetch, downloadUrl, {}, 'download', http)) as { results?: SingularRow[] };
  if (!Array.isArray(body?.results)) throw new Error('Singular download: no `results` array');
  return body.results;
}

export interface DataAvailability {
  date: string;
  allAvailable: boolean;
  /** Sources Singular has not finished for that date (empty when all are in). */
  pending: string[];
}

/**
 * Has Singular finished processing a date? The shape returned by the API:
 * `{ status: 0, value: { is_all_data_available: true, data_sources: [] } }`.
 * Reading the last day of a window before it is processed silently undercounts it.
 */
export async function fetchDataAvailability(date: string, opts: FetchReportOptions = {}): Promise<DataAvailability> {
  const apiKey = optional('SINGULAR_API_KEY', '');
  if (!apiKey) throw new Error('SINGULAR_API_KEY is not set');
  const doFetch = opts.fetchImpl ?? (fetch as unknown as FetchLike);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const q = new URLSearchParams({ api_key: apiKey, data_date: date, format: 'json' });
  const body = await requestJson(doFetch, `${BASE}/data_availability_status?${q}`, {}, 'data_availability_status', {
    requestTimeoutMs: opts.requestTimeoutMs ?? 30_000,
    retries: opts.retries ?? 2,
    sleep,
    onEvent: opts.onEvent,
  });
  const value = unwrap<{ is_all_data_available?: boolean; data_sources?: unknown[] }>(body, 'data_availability_status');
  const pending = (value.data_sources ?? [])
    .map((s) => (typeof s === 'string' ? s : String((s as Record<string, unknown>)?.name ?? (s as Record<string, unknown>)?.source ?? JSON.stringify(s))))
    .filter(Boolean);
  return { date, allAvailable: value.is_all_data_available === true, pending };
}

/**
 * Cheapest real call for `npm run doctor`: one GET that authenticates the key,
 * without queueing an async report on the account.
 */
export async function probeSingular(): Promise<DataAvailability> {
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  return fetchDataAvailability(day, { retries: 0 });
}
