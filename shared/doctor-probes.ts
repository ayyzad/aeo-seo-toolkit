/**
 * Live credential probes for `npm run doctor`.
 *
 * Each probe returns results instead of printing, so a caller decides what a failure means.
 * Every probe here is a free read (a models list, an account lookup, a one-row query), except
 * Serper's, which runs a real search: pass `{ free: true }` to skip it.
 *
 * App Store Connect and Singular are optional connectors: with no key they are skipped, never failed.
 */

import { ENV_REQUIREMENTS, optional, required, type EnvRequirement } from './config.js';
import { claudeRoute, createClaudeClient, describeClaudeRoute, routeModel } from './lib/claude-client.js';

export type ProbeStatus = 'ok' | 'fail' | 'skip';

export interface ProbeResult {
  /** Service name, e.g. `anthropic`, `gsc`. */
  name: string;
  status: ProbeStatus;
  detail: string;
  /** Extra line for the human report, e.g. who to grant access to. */
  hint?: string;
}

export interface ProbeOptions {
  /** Skip probes that spend anything (Serper runs a paid search). */
  free?: boolean;
  /** Keys the caller checked and found set. A probe whose key is not in it is skipped. Default: whatever the environment has. */
  keys?: ReadonlySet<string>;
}

const msg = (err: any, len = 80) => err?.message?.slice(0, len) || 'probe failed';
const has = (opts: ProbeOptions, key: string) => (opts.keys ? opts.keys.has(key) : Boolean(optional(key, '')));

/** Through AI Gateway the Anthropic key is unused, so it is not required. */
export function isKeyRequired(req: EnvRequirement): boolean {
  return req.required && !(req.key === 'ANTHROPIC_API_KEY' && claudeRoute() === 'gateway');
}

export function missingRequiredKeys(): EnvRequirement[] {
  return ENV_REQUIREMENTS.filter((r) => isKeyRequired(r) && !optional(r.key, ''));
}

export async function runProbes(opts: ProbeOptions = {}): Promise<ProbeResult[]> {
  const probes: Array<() => Promise<ProbeResult[]>> = [
    () => probeDatabase(opts),
    () => probeAnthropic(opts),
    () => probeSerper(opts),
    () => probeFirecrawl(opts),
    probeSanity,
    () => probeGsc(opts),
    () => probeGa4(opts),
    () => probeApify(opts),
    () => probeDataForSeo(opts),
    () => probeSingular(opts),
    () => probeAppStoreConnect(opts),
  ];
  const out: ProbeResult[] = [];
  for (const p of probes) out.push(...(await p()));
  return out;
}

/** The store every scan result and the ledger live in: reachable, and the ledger schema applied. */
async function probeDatabase(opts: ProbeOptions): Promise<ProbeResult[]> {
  if (!has(opts, 'DATABASE_URL')) return [{ name: 'database', status: 'skip', detail: 'skipped (no DATABASE_URL)' }];
  try {
    const { query } = await import('../decisions/ledger/store.mjs');
    const [row] = await query("select to_regclass('ledger_actions') is not null as ledger", []);
    if (!row?.ledger) {
      return [{ name: 'database', status: 'fail', detail: 'reachable, but the ledger tables are missing', hint: 'Run: npm run ledger -- db-init' }];
    }
    return [{ name: 'database', status: 'ok', detail: 'reachable, ledger schema applied' }];
  } catch (err: any) {
    return [{ name: 'database', status: 'fail', detail: msg(err, 120) }];
  }
}

async function probeAnthropic(opts: ProbeOptions): Promise<ProbeResult[]> {
  const viaGateway = claudeRoute() === 'gateway';
  if (!viaGateway && !has(opts, 'ANTHROPIC_API_KEY')) {
    return [{ name: 'anthropic', status: 'skip', detail: 'skipped (no key)' }];
  }
  try {
    const client = createClaudeClient();
    if (viaGateway) {
      // The gateway serves /v1/messages, not the models list: count tokens, which is free.
      await client.messages.countTokens({ model: routeModel('claude-haiku-5-5'), messages: [{ role: 'user', content: 'ping' }] });
    } else {
      await client.models.list({ limit: 1 });
    }
    return [{ name: 'anthropic', status: 'ok', detail: `reachable, ${describeClaudeRoute()}` }];
  } catch (err: any) {
    return [{ name: 'anthropic', status: 'fail', detail: `${describeClaudeRoute()}: ${msg(err)}` }];
  }
}

async function probeSerper(opts: ProbeOptions): Promise<ProbeResult[]> {
  if (!has(opts, 'SERPER_API_KEY')) return [{ name: 'serper', status: 'skip', detail: 'skipped (no key)' }];
  if (opts.free) return [{ name: 'serper', status: 'skip', detail: 'not probed: each probe spends a search credit' }];
  try {
    const res = await fetch('https://google.serper.dev/search', {
      method: 'POST',
      headers: {
        'X-API-KEY': required('SERPER_API_KEY'),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ q: 'espresso machine', num: 1 }),
    });
    if (!res.ok) {
      // Serper's body says why ("Not enough credits") — a bare 400 sent people chasing a code bug.
      let detail = '';
      try {
        detail = (await res.json())?.message ?? '';
      } catch {
        /* no body */
      }
      throw new Error(`HTTP ${res.status}${detail ? ` — ${detail}` : ''}`);
    }
    return [{ name: 'serper', status: 'ok', detail: 'reachable' }];
  } catch (err: any) {
    return [{ name: 'serper', status: 'fail', detail: msg(err) }];
  }
}

async function probeFirecrawl(opts: ProbeOptions): Promise<ProbeResult[]> {
  if (!has(opts, 'FIRECRAWL_API_KEY')) return [{ name: 'firecrawl', status: 'skip', detail: 'skipped (no key)' }];
  try {
    const res = await fetch('https://api.firecrawl.dev/v2/team/credit-usage', {
      headers: { Authorization: `Bearer ${required('FIRECRAWL_API_KEY')}` },
    });
    // A bad or unpaid key is a failure; other statuses (404 "no usage info") still prove the key and path.
    if (res.status === 401 || res.status === 403) throw new Error(`unauthorized (HTTP ${res.status})`);
    if (res.status === 402) throw new Error('payment required (HTTP 402)');
    return [{ name: 'firecrawl', status: 'ok', detail: `reachable (HTTP ${res.status})` }];
  } catch (err: any) {
    return [{ name: 'firecrawl', status: 'fail', detail: msg(err) }];
  }
}

/** Only sites whose `output.kind` is 'sanity' are probed; Markdown-output sites have nothing to check. */
async function probeSanity(): Promise<ProbeResult[]> {
  const { getSite, listSites } = await import('./sites/registry.js');
  const sanitySites = listSites()
    .map((id) => getSite(id))
    .filter((site) => site.output.kind === 'sanity');
  if (sanitySites.length === 0) return [{ name: 'sanity', status: 'skip', detail: 'skipped (no site uses a Sanity output)' }];
  const out: ProbeResult[] = [];
  for (const site of sanitySites) {
    if (site.output.kind !== 'sanity') continue;
    const { projectId, dataset, apiToken } = site.output;
    if (!projectId || !apiToken) {
      out.push({ name: 'sanity', status: 'fail', detail: `${site.id}: projectId or apiToken is empty` });
      continue;
    }
    try {
      const res = await fetch(
        `https://${projectId}.api.sanity.io/v2021-10-21/data/query/${dataset}?query=${encodeURIComponent('*[_type=="post"][0]._id')}`,
        { headers: { Authorization: `Bearer ${apiToken}` } },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      out.push({ name: 'sanity', status: 'ok', detail: `${site.id}: project ${projectId} / ${dataset}` });
    } catch (err: any) {
      out.push({ name: 'sanity', status: 'fail', detail: `${site.id}: ${msg(err)}` });
    }
  }
  return out;
}

async function probeGsc(opts: ProbeOptions): Promise<ProbeResult[]> {
  const { hasGoogleCredentials } = await import('./lib/google-auth.js');
  if (!has(opts, 'GSC_CREDENTIALS_PATH') && !hasGoogleCredentials()) {
    return [{ name: 'gsc', status: 'skip', detail: 'skipped (no credentials)' }];
  }
  try {
    const { google } = await import('googleapis');
    const { getGoogleAuth } = await import('./lib/google-auth.js');
    const { getSite, listSites } = await import('./sites/registry.js');
    const auth = getGoogleAuth();
    const searchconsole = google.searchconsole({ version: 'v1', auth });
    const out: ProbeResult[] = [];
    for (const id of listSites()) {
      const url = getSite(id).analytics.gscSiteUrl;
      if (!url) {
        out.push({ name: 'gsc', status: 'skip', detail: `${id} skipped (no gscSiteUrl)` });
        continue;
      }
      try {
        await searchconsole.sites.get({ siteUrl: url });
        out.push({ name: 'gsc', status: 'ok', detail: `${id} ${url}` });
      } catch (err: any) {
        out.push({ name: 'gsc', status: 'fail', detail: `${id} ${msg(err)}` });
      }
    }
    return out;
  } catch (err: any) {
    return [{ name: 'gsc', status: 'fail', detail: msg(err) }];
  }
}

async function probeGa4(opts: ProbeOptions): Promise<ProbeResult[]> {
  const { hasGoogleCredentials } = await import('./lib/google-auth.js');
  if (!has(opts, 'GSC_CREDENTIALS_PATH') && !has(opts, 'GA4_CREDENTIALS_PATH') && !hasGoogleCredentials()) {
    return [{ name: 'ga4', status: 'skip', detail: 'skipped (no credentials)' }];
  }
  try {
    const { getOrganicTotals, isGa4Configured } = await import('./lib/ga4.js');
    const { getServiceAccountEmail } = await import('./lib/google-auth.js');
    const { getSite, listSites } = await import('./sites/registry.js');
    const end = new Date();
    const start = new Date();
    start.setDate(end.getDate() - 7);
    const fmt = (d: Date) => d.toISOString().slice(0, 10);
    const sa = getServiceAccountEmail();
    const out: ProbeResult[] = [];
    for (const id of listSites()) {
      const propertyId = getSite(id).analytics.ga4PropertyId.replace(/^properties\//, '');
      if (!isGa4Configured(propertyId)) {
        out.push({ name: 'ga4', status: 'skip', detail: `${id} skipped (no ga4PropertyId)` });
        continue;
      }
      try {
        const totals = await getOrganicTotals(fmt(start), fmt(end), propertyId);
        out.push({
          name: 'ga4',
          status: 'ok',
          detail: `${id} properties/${propertyId} · organic sessions(7d)=${totals.sessions}${sa ? ` · sa=${sa}` : ''}`,
        });
      } catch (err: any) {
        const m = msg(err, 120);
        out.push({
          name: 'ga4',
          status: 'fail',
          detail: `${id} ${m}`,
          hint: /permission|403|401/i.test(m) && sa ? `Grant Viewer on the GA4 property to: ${sa}` : undefined,
        });
      }
    }
    return out;
  } catch (err: any) {
    return [{ name: 'ga4', status: 'fail', detail: msg(err, 120) }];
  }
}

async function probeApify(opts: ProbeOptions): Promise<ProbeResult[]> {
  if (!has(opts, 'APIFY_TOKEN')) return [{ name: 'apify', status: 'skip', detail: 'skipped (no APIFY_TOKEN)' }];
  try {
    const { probeApifyToken } = await import('./lib/apify.js');
    const me = await probeApifyToken();
    return [{ name: 'apify', status: 'ok', detail: me.username ? `user=${me.username}` : 'token ok' }];
  } catch (err: any) {
    return [{ name: 'apify', status: 'fail', detail: msg(err, 100) }];
  }
}

async function probeDataForSeo(opts: ProbeOptions): Promise<ProbeResult[]> {
  if (!has(opts, 'DATAFORSEO_LOGIN') || !has(opts, 'DATAFORSEO_PASSWORD')) {
    return [{ name: 'dataforseo', status: 'skip', detail: 'skipped (no login/password)' }];
  }
  try {
    const { probeDataForSeo: probe } = await import('./lib/dataforseo.js');
    const me = await probe();
    return [{ name: 'dataforseo', status: 'ok', detail: `${me.login || 'ok'}${me.money != null ? ` · balance ~$${me.money.toFixed(2)}` : ''}` }];
  } catch (err: any) {
    return [{ name: 'dataforseo', status: 'fail', detail: msg(err, 100) }];
  }
}

/** Optional conversion connector: nothing is called, and nothing is wrong, when the key is unset. */
async function probeSingular(opts: ProbeOptions): Promise<ProbeResult[]> {
  if (!has(opts, 'SINGULAR_API_KEY')) return [{ name: 'singular', status: 'skip', detail: 'skipped (optional, no SINGULAR_API_KEY)' }];
  try {
    const { probeSingular: probe } = await import('./lib/singular.js');
    const a = await probe();
    return [{ name: 'singular', status: 'ok', detail: `key ok · data for ${a.date} ${a.allAvailable ? 'complete' : 'still arriving'}` }];
  } catch (err: any) {
    return [{ name: 'singular', status: 'fail', detail: msg(err, 100) }];
  }
}

/** Optional conversion connector: needs the three key vars and an app id (site config or ASC_APP_ID). */
async function probeAppStoreConnect(opts: ProbeOptions): Promise<ProbeResult[]> {
  const keys = ['ASC_ISSUER_ID', 'ASC_KEY_ID', 'ASC_PRIVATE_KEY_PATH'];
  if (!keys.every((k) => has(opts, k))) {
    return [{ name: 'app-store', status: 'skip', detail: 'skipped (optional, ASC_ISSUER_ID / ASC_KEY_ID / ASC_PRIVATE_KEY_PATH not all set)' }];
  }
  try {
    const { getSite, listSites } = await import('./sites/registry.js');
    const { probeAppStoreConnect: probe } = await import('./lib/app-store-connect.js');
    const appIds = listSites()
      .map((id) => getSite(id).analytics.appStore?.appId)
      .filter((id): id is string => Boolean(id));
    const fallback = optional('ASC_APP_ID', '');
    if (!appIds.length && fallback) appIds.push(fallback);
    if (!appIds.length) return [{ name: 'app-store', status: 'skip', detail: 'skipped (no app id: set ASC_APP_ID or the site config appStore.appId)' }];
    const out: ProbeResult[] = [];
    for (const appId of [...new Set(appIds)]) {
      const me = await probe(appId);
      out.push({ name: 'app-store', status: 'ok', detail: `${me.name}${me.ongoingRequest ? ' · ongoing analytics request present' : ' · no ongoing analytics request yet'}` });
    }
    return out;
  } catch (err: any) {
    return [{ name: 'app-store', status: 'fail', detail: msg(err, 100) }];
  }
}
