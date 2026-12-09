#!/usr/bin/env tsx
/**
 * Doctor — validate env / credential connections for blog + intelligence.
 *
 * Usage:
 *   npm run doctor
 *   npm run doctor -- --domain blog
 *   npm run doctor -- --domain intelligence
 */

import chalk from 'chalk';
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { ENV_REQUIREMENTS, optional, required } from './config.js';

const { values: args } = parseArgs({
  options: {
    domain: { type: 'string' },
  },
  strict: false,
});

const domainFilter = args.domain as string | undefined;

type Status = 'ok' | 'missing' | 'warn' | 'skip';

interface CheckResult {
  key: string;
  domain: string;
  status: Status;
  detail: string;
}

function checkPresent(key: string, isRequired: boolean): CheckResult['status'] {
  const val = optional(key, '');
  if (val) return 'ok';
  return isRequired ? 'missing' : 'skip';
}

async function main() {
  console.log(chalk.bold('\n=== AEO + SEO Toolkit Doctor ===\n'));

  const results: CheckResult[] = [];
  const reqs = domainFilter
    ? ENV_REQUIREMENTS.filter(r => r.domain === domainFilter || r.domain === 'shared')
    : ENV_REQUIREMENTS;

  if (domainFilter && !['blog', 'intelligence', 'shared'].includes(domainFilter)) {
    console.error(chalk.red(`Unknown --domain "${domainFilter}". Use blog | intelligence | shared.`));
    process.exit(1);
  }

  for (const req of reqs) {
    const status = checkPresent(req.key, req.required);
    let detail = req.description;

    if (status === 'ok' && (req.key === 'GSC_CREDENTIALS_PATH' || req.key === 'GA4_CREDENTIALS_PATH')) {
      const path = optional(req.key, '');
      if (path && !existsSync(path)) {
        results.push({
          key: req.key,
          domain: req.domain,
          status: 'warn',
          detail: `Set but file not found: ${path}`,
        });
        continue;
      }
      if (path) detail = `${req.description} (${path})`;
    }

    if (status === 'ok' && req.key === 'SANITY_DATASET') {
      detail = `${req.description} → ${optional('SANITY_DATASET', 'production')}`;
    }

    results.push({
      key: req.key,
      domain: req.domain,
      status,
      detail,
    });
  }

  // Grouped print
  const byDomain = new Map<string, CheckResult[]>();
  for (const r of results) {
    const list = byDomain.get(r.domain) ?? [];
    list.push(r);
    byDomain.set(r.domain, list);
  }

  const icon = (s: Status) => {
    if (s === 'ok') return chalk.green('✓');
    if (s === 'missing') return chalk.red('✗');
    if (s === 'warn') return chalk.yellow('!');
    return chalk.dim('·');
  };

  for (const [domain, checks] of byDomain) {
    console.log(chalk.cyan(`${domain}`));
    for (const c of checks) {
      console.log(`  ${icon(c.status)} ${c.key.padEnd(28)} ${chalk.dim(c.detail)}`);
    }
    console.log();
  }

  // Soft live probes when keys are present (fail open — report only)
  console.log(chalk.cyan('live probes'));
  await probeAnthropic(results);
  await probeSerper(results);
  await probeFirecrawl(results);
  await probeSanity(results);
  await probeGsc(results);
  await probeGa4(results);
  await probeApify(results);
  await probeDataForSeo(results);
  await probeSingularConnector(results);
  await probeAppStoreConnector(results);
  console.log();

  const missing = results.filter(r => r.status === 'missing');
  const warns = results.filter(r => r.status === 'warn');

  if (missing.length === 0 && warns.length === 0) {
    console.log(chalk.green('All required connections look set.\n'));
    process.exit(0);
  }

  if (missing.length > 0) {
    console.log(chalk.red(`${missing.length} required key(s) missing:`));
    for (const m of missing) console.log(chalk.red(`  - ${m.key}`));
  }
  if (warns.length > 0) {
    console.log(chalk.yellow(`${warns.length} warning(s) — intelligence tools may fail until fixed.`));
  }
  console.log(chalk.dim('\nCopy .env.example → .env (or .env.local) and fill in values.\n'));
  process.exit(missing.length > 0 ? 1 : 0);
}

function has(results: CheckResult[], key: string): boolean {
  return results.some(r => r.key === key && r.status === 'ok');
}

async function probeAnthropic(results: CheckResult[]) {
  if (!has(results, 'ANTHROPIC_API_KEY')) {
    console.log(`  ${chalk.dim('·')} anthropic ${chalk.dim('skipped (no key)')}`);
    return;
  }
  try {
    // Lazy import so missing key doesn't throw at module load during doctor
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    const client = new Anthropic({ apiKey: required('ANTHROPIC_API_KEY') });
    // Lightweight models list call
    await client.models.list({ limit: 1 });
    console.log(`  ${chalk.green('✓')} anthropic ${chalk.dim('reachable')}`);
  } catch (err: any) {
    console.log(`  ${chalk.yellow('!')} anthropic ${chalk.dim(err.message?.slice(0, 80) || 'probe failed')}`);
  }
}

async function probeSerper(results: CheckResult[]) {
  if (!has(results, 'SERPER_API_KEY')) {
    console.log(`  ${chalk.dim('·')} serper ${chalk.dim('skipped (no key)')}`);
    return;
  }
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
    console.log(`  ${chalk.green('✓')} serper ${chalk.dim('reachable')}`);
  } catch (err: any) {
    console.log(`  ${chalk.yellow('!')} serper ${chalk.dim(err.message?.slice(0, 80) || 'probe failed')}`);
  }
}

async function probeFirecrawl(results: CheckResult[]) {
  if (!has(results, 'FIRECRAWL_API_KEY')) {
    console.log(`  ${chalk.dim('·')} firecrawl ${chalk.dim('skipped (no key)')}`);
    return;
  }
  try {
    const res = await fetch('https://api.firecrawl.dev/v1/team/credit-usage', {
      headers: { Authorization: `Bearer ${required('FIRECRAWL_API_KEY')}` },
    });
    // 200 or 401/404 still proves the network path; only network errors are hard fails
    if (res.status === 401) throw new Error('unauthorized');
    console.log(`  ${chalk.green('✓')} firecrawl ${chalk.dim(`reachable (HTTP ${res.status})`)}`);
  } catch (err: any) {
    console.log(`  ${chalk.yellow('!')} firecrawl ${chalk.dim(err.message?.slice(0, 80) || 'probe failed')}`);
  }
}

/** Only sites whose `output.kind` is 'sanity' are probed; Markdown-output sites have nothing to check. */
async function probeSanity(_results: CheckResult[]) {
  const { getSite, listSites } = await import('./sites/registry.js');
  const sanitySites = listSites()
    .map((id) => getSite(id))
    .filter((site) => site.output.kind === 'sanity');
  if (sanitySites.length === 0) {
    console.log(`  ${chalk.dim('·')} sanity ${chalk.dim('skipped (no site uses a Sanity output)')}`);
    return;
  }
  for (const site of sanitySites) {
    if (site.output.kind !== 'sanity') continue;
    const { projectId, dataset, apiToken } = site.output;
    if (!projectId || !apiToken) {
      console.log(`  ${chalk.yellow('!')} sanity ${chalk.dim(`${site.id}: projectId or apiToken is empty`)}`);
      continue;
    }
    try {
      const res = await fetch(
        `https://${projectId}.api.sanity.io/v2021-10-21/data/query/${dataset}?query=${encodeURIComponent('*[_type=="post"][0]._id')}`,
        { headers: { Authorization: `Bearer ${apiToken}` } },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      console.log(`  ${chalk.green('✓')} sanity ${chalk.dim(`${site.id}: project ${projectId} / ${dataset}`)}`);
    } catch (err: any) {
      console.log(`  ${chalk.yellow('!')} sanity ${chalk.dim(`${site.id}: ${err.message?.slice(0, 80) || 'probe failed'}`)}`);
    }
  }
}

async function probeGsc(results: CheckResult[]) {
  if (!has(results, 'GSC_CREDENTIALS_PATH') && !optional('GSC_CREDENTIALS_PATH', '')) {
    console.log(`  ${chalk.dim('·')} gsc ${chalk.dim('skipped (no credentials path)')}`);
    return;
  }
  try {
    const { google } = await import('googleapis');
    const { getGoogleAuth } = await import('./lib/google-auth.js');
    const { getSite, listSites } = await import('./sites/registry.js');
    const auth = getGoogleAuth();
    const searchconsole = google.searchconsole({ version: 'v1', auth });
    for (const id of listSites()) {
      const url = getSite(id).analytics.gscSiteUrl;
      if (!url) {
        console.log(`  ${chalk.dim('·')} gsc ${chalk.dim(`${id} skipped (no gscSiteUrl)`)}`);
        continue;
      }
      try {
        await searchconsole.sites.get({ siteUrl: url });
        console.log(`  ${chalk.green('✓')} gsc ${chalk.dim(`${id} ${url}`)}`);
      } catch (err: any) {
        console.log(`  ${chalk.yellow('!')} gsc ${chalk.dim(`${id} ${err.message?.slice(0, 80) || 'probe failed'}`)}`);
      }
    }
  } catch (err: any) {
    console.log(`  ${chalk.yellow('!')} gsc ${chalk.dim(err.message?.slice(0, 80) || 'probe failed')}`);
  }
}

async function probeGa4(results: CheckResult[]) {
  const hasCreds =
    has(results, 'GSC_CREDENTIALS_PATH') || has(results, 'GA4_CREDENTIALS_PATH') || !!optional('GSC_CREDENTIALS_PATH', '') || !!optional('GA4_CREDENTIALS_PATH', '');
  if (!hasCreds) {
    console.log(`  ${chalk.dim('·')} ga4 ${chalk.dim('skipped (no credentials path)')}`);
    return;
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
    for (const id of listSites()) {
      const propertyId = getSite(id).analytics.ga4PropertyId.replace(/^properties\//, '');
      if (!isGa4Configured(propertyId)) {
        console.log(`  ${chalk.dim('·')} ga4 ${chalk.dim(`${id} skipped (no ga4PropertyId)`)}`);
        continue;
      }
      try {
        const totals = await getOrganicTotals(fmt(start), fmt(end), propertyId);
        console.log(
          `  ${chalk.green('✓')} ga4 ${chalk.dim(`${id} properties/${propertyId} · organic sessions(7d)=${totals.sessions}${sa ? ` · sa=${sa}` : ''}`)}`,
        );
      } catch (err: any) {
        const msg = err.message?.slice(0, 120) || 'probe failed';
        console.log(`  ${chalk.yellow('!')} ga4 ${chalk.dim(`${id} ${msg}`)}`);
        if (/permission|403|401/i.test(msg) && sa) {
          console.log(chalk.dim(`      Grant Viewer on the GA4 property to: ${sa}`));
        }
      }
    }
  } catch (err: any) {
    const msg = err.message?.slice(0, 120) || 'probe failed';
    console.log(`  ${chalk.yellow('!')} ga4 ${chalk.dim(msg)}`);
  }
}

async function probeApify(results: CheckResult[]) {
  if (!has(results, 'APIFY_TOKEN')) {
    console.log(`  ${chalk.dim('·')} apify ${chalk.dim('skipped (no APIFY_TOKEN)')}`);
    return;
  }
  try {
    const { probeApifyToken } = await import('./lib/apify.js');
    const me = await probeApifyToken();
    console.log(
      `  ${chalk.green('✓')} apify ${chalk.dim(me.username ? `user=${me.username}` : 'token ok')}`,
    );
  } catch (err: any) {
    console.log(`  ${chalk.yellow('!')} apify ${chalk.dim(err.message?.slice(0, 100) || 'probe failed')}`);
  }
}

async function probeDataForSeo(results: CheckResult[]) {
  if (!has(results, 'DATAFORSEO_LOGIN') || !has(results, 'DATAFORSEO_PASSWORD')) {
    console.log(`  ${chalk.dim('·')} dataforseo ${chalk.dim('skipped (no login/password)')}`);
    return;
  }
  try {
    const { probeDataForSeo: probe } = await import('./lib/dataforseo.js');
    const me = await probe();
    console.log(
      `  ${chalk.green('✓')} dataforseo ${chalk.dim(
        `${me.login || 'ok'}${me.money != null ? ` · balance ~$${me.money.toFixed(2)}` : ''}`,
      )}`,
    );
  } catch (err: any) {
    console.log(
      `  ${chalk.yellow('!')} dataforseo ${chalk.dim(err.message?.slice(0, 100) || 'probe failed')}`,
    );
  }
}

/** Optional conversion connector: nothing is called, and nothing is wrong, when the key is unset. */
async function probeSingularConnector(results: CheckResult[]) {
  if (!has(results, 'SINGULAR_API_KEY')) {
    console.log(`  ${chalk.dim('·')} singular ${chalk.dim('skipped (optional, no SINGULAR_API_KEY)')}`);
    return;
  }
  try {
    const { probeSingular } = await import('./lib/singular.js');
    const res = await probeSingular();
    console.log(`  ${chalk.green('✓')} singular ${chalk.dim(`key ok · data for ${res.date} ${res.allAvailable ? 'complete' : 'still arriving'}`)}`);
  } catch (err: any) {
    console.log(`  ${chalk.yellow('!')} singular ${chalk.dim(err.message?.slice(0, 100) || 'probe failed')}`);
  }
}

/** Optional conversion connector: needs the three key vars and an app id (site config or ASC_APP_ID). */
async function probeAppStoreConnector(results: CheckResult[]) {
  const keys = ['ASC_ISSUER_ID', 'ASC_KEY_ID', 'ASC_PRIVATE_KEY_PATH'];
  if (!keys.every((k) => has(results, k))) {
    console.log(`  ${chalk.dim('·')} app-store ${chalk.dim('skipped (optional, ASC_ISSUER_ID / ASC_KEY_ID / ASC_PRIVATE_KEY_PATH not all set)')}`);
    return;
  }
  try {
    const { getSite, listSites } = await import('./sites/registry.js');
    const { probeAppStoreConnect } = await import('./lib/app-store-connect.js');
    const appIds = listSites()
      .map((id) => getSite(id).analytics.appStore?.appId)
      .filter((id): id is string => Boolean(id));
    const fallback = optional('ASC_APP_ID', '');
    if (!appIds.length && fallback) appIds.push(fallback);
    if (!appIds.length) {
      console.log(`  ${chalk.dim('·')} app-store ${chalk.dim('skipped (no app id: set ASC_APP_ID or the site config appStore.appId)')}`);
      return;
    }
    for (const appId of [...new Set(appIds)]) {
      const me = await probeAppStoreConnect(appId);
      console.log(`  ${chalk.green('✓')} app-store ${chalk.dim(`${me.name}${me.ongoingRequest ? ' · ongoing analytics request present' : ' · no ongoing analytics request yet'}`)}`);
    }
  } catch (err: any) {
    console.log(`  ${chalk.yellow('!')} app-store ${chalk.dim(err.message?.slice(0, 100) || 'probe failed')}`);
  }
}

main().catch(err => {
  console.error(chalk.red(`Fatal: ${err.message}`));
  process.exit(1);
});
