/**
 * App Store sources — App Store Connect Analytics Reports. OPTIONAL connector.
 *
 * Splits the installs an attribution tool calls "Organic" by where in the App Store they
 * came from: App Store search, browse, web referrer, app referrer. Each maps
 * onto a different organic lever (see intelligence/app-store-lib.ts).
 *
 * Usage:
 *   npm run app-store                          # 28 days ending 3 days ago (Apple completes data in 2-3 days)
 *   npm run app-store -- --start 2026-09-25 --end 2026-10-20
 *   npm run app-store -- --json                # the snapshot on stdout, nothing written
 *   npm run app-store -- --snapshot --start 2026-08-01 --end 2026-09-21   # history, from the ONE_TIME_SNAPSHOT request
 *
 * Needs ASC_ISSUER_ID, ASC_KEY_ID, ASC_PRIVATE_KEY_PATH (the .p8) and the app id
 * (SiteConfig.analytics.appStore.appId, or ASC_APP_ID), and an ONGOING analytics report request on the app (created once; the command
 * never creates one). Read-only against App Store Connect.
 *
 * Writes sites/<site>/research/app-store-<start>_<end>.md and the same-named
 * snapshot (plus latest.json when the run was complete) under
 * sites/<site>/app-store-snapshots/. One key = one team: run it for the site whose app that team owns.
 *
 * Exit 0 when the downloads report was read (ok or degraded); 1 otherwise.
 */

import chalk from 'chalk';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';
import { AppStoreConnect, isAscConfigured } from '../../shared/lib/app-store-connect.js';
import {
  DETAILED_COLUMNS,
  DISCOVERY_COLUMNS,
  DOWNLOAD_COLUMNS,
  REPORTS,
  byTerritory,
  bySource,
  dailyFirstTime,
  instancesForWindow,
  missingDays,
  readInstances,
  referrers,
  type Row,
} from '../app-store-lib.js';
import { windowError } from '../singular-lib.js';
import { renderAppStoreReport, type AppStoreSeed } from '../app-store-report.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    start: { type: 'string' },
    end: { type: 'string' },
    json: { type: 'boolean', default: false },
    snapshot: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const asJson = Boolean(args.json);
/** Read the ONE_TIME_SNAPSHOT (history) request instead of the ONGOING one. */
const accessType = args.snapshot ? 'ONE_TIME_SNAPSHOT' : 'ONGOING';
const isoDay = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
const today = isoDay(0);
const endDate = String(args.end ?? isoDay(3));
const startDate = String(args.start ?? new Date(Date.parse(`${endDate}T00:00:00Z`) - 27 * 86_400_000).toISOString().slice(0, 10));
const runId = randomUUID();
const started = Date.now();
const say = (s: string) => {
  if (!asJson) console.error(s);
};

function gitSha(): string | null {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

async function main() {
  const invalid = windowError(startDate, endDate, today);
  if (invalid) throw new Error(invalid);
  const site = getSite(siteId);
  const appId = site.analytics.appStore?.appId ?? '';
  if (!isAscConfigured(appId)) {
    throw new Error('ASC_ISSUER_ID, ASC_KEY_ID and ASC_PRIVATE_KEY_PATH must be set, plus the app id (analytics.appStore.appId or ASC_APP_ID). See docs/sources/conversion-connectors.md.');
  }
  const asc = new AppStoreConnect();
  const app = await asc.app(appId);
  const requestId = await asc.requestId(appId, accessType);
  if (!requestId) {
    throw new Error(`${app.name} has no active ${accessType} analytics report request. Create one once (docs/sources/conversion-connectors.md)${accessType === 'ONGOING' ? '; Apple stops a request nobody reads' : ''}.`);
  }
  const defs = await asc.reports(requestId);
  const reportRuns: AppStoreSeed['manifest']['reports'] = [];
  const gaps: string[] = [];

  /** One report's rows in the window, each day read once; null when it could not be read (recorded, never thrown for optional reports). */
  async function read(name: string, columns: readonly string[], required: boolean): Promise<Row[] | null> {
    const def = defs.find((d) => d.name === name);
    if (!def) {
      reportRuns.push({ name, state: 'missing', instances: 0, rows: 0, detail: 'not on the request' });
      if (required) throw new Error(`${name} is not among the request's reports`);
      return null;
    }
    try {
      const instances = instancesForWindow(await asc.dailyInstances(def.id), startDate, endDate);
      const downloaded: Array<{ processingDate: string; texts: string[] }> = [];
      for (const inst of instances) downloaded.push({ processingDate: inst.processingDate, texts: await asc.instanceText(inst.id) });
      // Instances land 1-2 days after a request is created; before that there is nothing to report.
      if (required && instances.length === 0) {
        throw new Error(`no ${name} data for ${startDate} → ${endDate} yet (Apple delivers the first daily instances 1–2 days after the request is created)`);
      }
      // Consecutive instances repeat a day; each day is read once, from the latest (see latestInstancePerDay).
      const { rows, repeatedDays, conflictingDays } = readInstances(downloaded, columns, name, { start: startDate, end: endDate });
      reportRuns.push({ name, state: 'ok', instances: instances.length, rows: rows.length, repeatedDays: repeatedDays.length, conflictingDays });
      const restated = conflictingDays.length ? `, ${conflictingDays.length} restated by a later instance (latest kept)` : '';
      say(chalk.dim(`  ${name}: ${instances.length} instance(s), ${rows.length} row(s), ${repeatedDays.length} repeated day(s) read once${restated}`));
      return rows;
    } catch (err: any) {
      reportRuns.push({ name, state: 'failed', instances: 0, rows: 0, detail: String(err?.message ?? err).slice(0, 200) });
      if (required) throw err;
      say(chalk.yellow(`  ${name}: FAILED (${err?.message ?? err})`));
      return null;
    }
  }

  say(chalk.dim(`App Store sources for ${app.name}, ${startDate} → ${endDate}…`));
  const downloads = (await read(REPORTS.downloads, DOWNLOAD_COLUMNS, true))!;
  const discovery = await read(REPORTS.discovery, DISCOVERY_COLUMNS, false);
  const detailed = await read(REPORTS.downloadsDetailed, DETAILED_COLUMNS, false);

  const sources = bySource(downloads, discovery, startDate, endDate);
  const missing = missingDays(downloads, startDate, endDate);
  if (missing.length) gaps.push(`No downloads data yet for ${missing.length} day(s): ${missing[0]}${missing.length > 1 ? ` … ${missing[missing.length - 1]}` : ''}. Those days read \`…\`, not 0.`);
  if (!discovery) gaps.push('Discovery and Engagement report unavailable: impressions, page views and conversion read n/a.');
  if (!detailed) gaps.push('Detailed downloads report unavailable: no named referrers.');

  const seed: AppStoreSeed = {
    siteName: site.displayName,
    app: { appId, ...app },
    manifest: {
      runId,
      generatedAt: new Date().toISOString(),
      gitSha: gitSha(),
      command: `npm run app-store${args.snapshot ? ' -- --snapshot' : ''}`,
      window: { start: startDate, end: endDate, today },
      reports: reportRuns,
      totalMs: Date.now() - started,
    },
    health: gaps.length ? 'degraded' : 'ok',
    gaps,
    missingDays: missing,
    sources,
    totals: {
      firstTimeDownloads: sources.reduce((a, r) => a + r.firstTimeDownloads, 0),
      redownloads: sources.reduce((a, r) => a + r.redownloads, 0),
      impressions: sources.reduce((a, r) => a + r.impressions, 0),
      productPageViews: sources.reduce((a, r) => a + r.productPageViews, 0),
    },
    territories: byTerritory(downloads, startDate, endDate),
    referrers: detailed ? referrers(detailed, startDate, endDate) : null,
    daily: dailyFirstTime(downloads, startDate, endDate),
  };

  if (asJson) {
    console.log(JSON.stringify(seed, null, 2));
    return;
  }

  // A snapshot run gets its own name so it never overwrites the ongoing one for the same window.
  const stamp = `${startDate}_${endDate}${args.snapshot ? '-history' : ''}`;
  const seedDir = resolve(getSiteDir(siteId), 'app-store-snapshots');
  mkdirSync(seedDir, { recursive: true });
  const json = JSON.stringify(seed, null, 2) + '\n';
  const dated = join(seedDir, `${stamp}.json`);
  writeFileSync(dated, json);
  // latest.json is the ontology seed: only a complete window from the ONGOING request replaces it.
  // A history run describes the past, not the current state, so it never does.
  const promote = seed.health === 'ok' && !args.snapshot;
  if (promote) writeFileSync(join(seedDir, 'latest.json'), json);

  const researchDir = resolve(getSiteDir(siteId), 'research');
  mkdirSync(researchDir, { recursive: true });
  const md = resolve(researchDir, `app-store-${stamp}.md`);
  writeFileSync(md, renderAppStoreReport(seed));

  const t = seed.totals;
  console.log(chalk.green(`\nReport: ${md}`));
  if (!promote) console.log(chalk.dim(`latest.json left unchanged (${args.snapshot ? 'history run' : `run ${seed.health}`}); this run is in ${dated}`));
  console.log(chalk.bold(`\n${t.firstTimeDownloads} first-time downloads (${t.redownloads} redownloads)`));
  for (const r of sources.filter((x) => x.firstTimeDownloads > 0 || x.impressions > 0)) {
    console.log(`  ${r.source.padEnd(24)} ${String(r.firstTimeDownloads).padStart(6)} downloads  ${String(r.impressions).padStart(7)} impressions  ${String(r.productPageViews).padStart(6)} page views`);
  }
  const colour = seed.health === 'ok' ? chalk.green : chalk.yellow;
  console.log(colour(`\nhealth ${seed.health} · run ${runId} · ${((Date.now() - started) / 1000).toFixed(1)}s\n`));
}

main().catch((err) => {
  console.error(chalk.red(err?.message ?? err));
  process.exit(1);
});
