/**
 * Website → install funnel — GA4 + Search Console + Singular. OPTIONAL connector.
 *
 * GA4 says who landed, where, and who tapped the store button; Singular says
 * who followed the link, installed, and what they did next (activation at
 * 1/7/30 days, retention); Search Console adds the search clicks per page and
 * behind the google row. Joined on the channel the website writes into
 * Singular's `pcn` (intelligence/singular-lib.ts). Analytics past the join:
 * intelligence/singular-analytics.ts. Markdown: intelligence/singular-report.ts.
 *
 * Usage:
 *   npm run singular                          # last 28 days (never before the link existed)
 *   npm run singular -- --site my-site --start 2026-09-23 --end 2026-10-20
 *   npm run singular -- --json                # one JSON document on stdout, nothing written
 *   npm run singular -- --log-json            # structured progress lines on stderr
 *   npm run singular -- --out ~/Desktop
 *
 * Needs SINGULAR_API_KEY (Singular → Developer Tools → Reporting API key); without it the command
 * exits and the suite step is skipped, not failed. GA4 and Search Console are optional: without them
 * the Singular half is reported and their columns read `n/a`, never 0.
 *
 * Cohort events, release dates and the tap/click key event come from the site's config
 * (SiteConfig.analytics.attribution and primaryKeyEvent).
 *
 * Exit: 0 when the Singular report succeeded (health ok or degraded, the
 * report says which source was missing); 1 when it did not.
 *
 * Writes sites/<site>/research/singular-funnel-<start>_<end>.md and the same-named
 * snapshot (plus latest.json when the run was complete) under sites/<site>/singular-snapshots/.
 * One Singular account = one app: run it for the site that owns the account.
 */

import chalk from 'chalk';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { google } from 'googleapis';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { getGoogleAuth } from '../../shared/lib/google-auth.js';
import { isGa4Configured } from '../../shared/lib/ga4.js';
import { querySearchAnalytics } from '../../shared/lib/gsc.js';
import { ga4PropertyId, gscSiteUrl } from '../../shared/sites/analytics.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';
import {
  fetchDataAvailability,
  fetchSingularReport,
  isSingularConfigured,
  type SingularEvent,
  type SingularRow,
} from '../../shared/lib/singular.js';
import {
  NO_ATTRIBUTION_LIMITS,
  SINGULAR_DIMENSIONS,
  SINGULAR_METRICS,
  TAP_CHECK_MIN_EVENTS,
  TAP_CHECK_TOLERANCE,
  buildWebFunnel,
  clampStart,
  ga4ByChannel,
  splitSingularRows,
  windowError,
  type Ga4ChannelRow,
} from '../singular-lib.js';
import {
  COHORT_PERIODS,
  cohortMetricIds,
  activation,
  aggregateBy,
  breakdown,
  dailySeries,
  delta,
  isWebsiteSource,
  joinLandingPages,
  missingCohortColumns,
  priorWindow,
  resolveChannelRegistrations,
  scrubDetail,
  sessionSources,
  retention,
  runHealth,
  sumAggs,
  type RunManifest,
  type SourceRun,
} from '../singular-analytics.js';
import { renderReport, type ReportInput } from '../singular-report.js';
import type { CohortCatalog } from '../singular-analytics.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    start: { type: 'string' },
    end: { type: 'string' },
    out: { type: 'string' },
    json: { type: 'boolean', default: false },
    'log-json': { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const asJson = Boolean(args.json);
const logJson = Boolean(args['log-json']);
const outDir = args.out ? String(args.out).replace(/^~/, homedir()) : undefined;
const isoDay = (msAgo: number) => new Date(Date.now() - msAgo).toISOString().slice(0, 10);
const today = isoDay(0);
const endDate = String(args.end ?? isoDay(86_400_000));
const requestedStart = String(args.start ?? isoDay(28 * 86_400_000));
const siteConfig = getSite(siteId);
const attribution = siteConfig.analytics.attribution ?? {};
const dates = {
  websiteLinkLiveFrom: attribution.websiteLinkLiveFrom ?? NO_ATTRIBUTION_LIMITS.websiteLinkLiveFrom,
  serverAttributionFrom: attribution.serverAttributionFrom ?? NO_ATTRIBUTION_LIMITS.serverAttributionFrom,
  sdkLiveFrom: attribution.sdkLiveFrom ?? null,
  eventsTrackedFrom: attribution.eventsTrackedFrom ?? null,
};
const catalog: CohortCatalog = { events: attribution.events ?? [], retainedUsersId: attribution.retainedUsersId };
const { start: startDate, clamped } = clampStart(requestedStart, dates.websiteLinkLiveFrom);
const runId = randomUUID();
const runStarted = Date.now();

/** Progress on stderr (stdout stays clean for --json). JSON lines with --log-json. */
function log(event: string, fields: Record<string, unknown> = {}, human?: string) {
  if (logJson) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), runId, cmd: 'singular', event, ...fields }));
  } else if (human) {
    console.error(human);
  }
}

function gitSha(): string | null {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

const sources: SourceRun[] = [];

/**
 * Run one source, time it, and record the outcome. Errors in optional sources
 * are recorded and swallowed (the report says so); a required one rethrows.
 */
async function track<T>(
  source: string,
  opts: { required: boolean; skip?: string; benign?: boolean },
  fn: (run: SourceRun) => Promise<{ value: T; rows: number }>,
): Promise<T | null> {
  const run: SourceRun = { source, state: 'ok', ms: 0, rows: null };
  sources.push(run);
  if (opts.skip) {
    run.state = 'skipped';
    run.detail = opts.skip;
    if (opts.benign) run.benign = true;
    log('source.skipped', { source, reason: opts.skip }, chalk.yellow(`  ${source}: skipped (${opts.skip})`));
    return null;
  }
  const t0 = Date.now();
  log('source.start', { source });
  try {
    const { value, rows } = await fn(run);
    run.ms = Date.now() - t0;
    run.rows = rows;
    log('source.ok', { source, ms: run.ms, rows }, chalk.dim(`  ${source}: ${rows} row(s) in ${(run.ms / 1000).toFixed(1)}s`));
    return value;
  } catch (err: any) {
    run.ms = Date.now() - t0;
    run.state = 'failed';
    run.detail = scrubDetail(String(err?.message ?? err)).slice(0, 200);
    log('source.failed', { source, ms: run.ms, error: run.detail }, chalk.yellow(`  ${source}: FAILED (${run.detail})`));
    if (opts.required) throw err;
    return null;
  }
}

/** Singular telemetry into the run record: report ids and HTTP attempts. */
function singularHooks(run: SourceRun) {
  run.attempts = 0;
  run.reportIds = [];
  return (e: SingularEvent) => {
    if (e.kind === 'http') {
      run.attempts = (run.attempts ?? 0) + 1;
      log('singular.http', { source: run.source, step: e.step, attempt: e.attempt, ms: e.ms, outcome: e.outcome });
    } else {
      if (!run.reportIds!.includes(e.reportId)) run.reportIds!.push(e.reportId);
      log('singular.report', { source: run.source, reportId: e.reportId, status: e.status, ms: e.ms });
    }
  };
}

async function main() {
  const invalid = windowError(requestedStart, endDate, today) ?? windowError(startDate, endDate, today);
  if (invalid) {
    console.error(chalk.red(invalid));
    process.exit(1);
  }
  const site = getSite(siteId);
  if (!isSingularConfigured()) {
    console.error(chalk.red('SINGULAR_API_KEY not set (Singular → Developer Tools → Reporting API key).'));
    process.exit(1);
  }
  const keyEvent = site.analytics.primaryKeyEvent;
  log(
    'run.start',
    { site: siteId, start: startDate, end: endDate, requestedStart, clamped, keyEvent },
    chalk.dim(`Website funnel ${startDate} → ${endDate}${clamped ? ` (clamped from ${requestedStart})` : ''}, run ${runId}`),
  );

  const propertyId = ga4PropertyId(site);
  const ga4Skip = isGa4Configured(propertyId) ? undefined : 'GA4 not configured (GA4_PROPERTY_ID + credentials)';
  const gscUrl = gscSiteUrl(site);
  const gscSkip = gscUrl ? undefined : 'Search Console not configured (GSC_SITE_URL)';
  const prior = priorWindow(startDate, endDate, dates);

  // Singular calls run one after another (async reports share an account
  // queue); the Google calls run alongside them.
  const singularChain = (async () => {
    const main = await track('singular.cohorts', { required: true }, async (run) => {
      const rows = await fetchSingularReport(
        {
          startDate,
          endDate,
          dimensions: SINGULAR_DIMENSIONS,
          metrics: SINGULAR_METRICS,
          ...(catalog.events.length ? { cohortMetrics: cohortMetricIds(catalog), cohortPeriods: [...COHORT_PERIODS] } : {}),
        },
        { onEvent: singularHooks(run) },
      );
      // Organic alone installs every day: an empty result is a wrong key scope or an
      // unprocessed window, not "nobody installed". Refuse it rather than print zeros.
      if (rows.length === 0) throw new Error(`Singular returned no rows for ${startDate} → ${endDate}: check the key's app scope and data availability`);
      const missing = missingCohortColumns(rows, catalog);
      if (missing.length) {
        throw new Error(`Singular returned no column for cohort metric(s) ${missing.join(', ')}: renamed or removed? Refusing to print them as 0.`);
      }
      return { value: rows, rows: rows.length };
    });
    const daily = await track('singular.daily', { required: false }, async (run) => {
      const rows = await fetchSingularReport(
        { startDate, endDate, dimensions: ['source', 'tracker_campaign_name'], metrics: ['tracker_clicks', 'tracker_installs'], timeBreakdown: 'day' },
        { onEvent: singularHooks(run) },
      );
      return { value: rows, rows: rows.length };
    });
    const previous = await track(
      'singular.previous',
      {
        required: false,
        skip: prior.coverage === 'none' ? `link not live in ${prior.start} → ${prior.end}` : undefined,
        benign: true,
      },
      async (run) => {
        const rows = await fetchSingularReport(
          { startDate: prior.start, endDate: prior.end, dimensions: ['source'], metrics: ['tracker_clicks', 'tracker_installs'] },
          { onEvent: singularHooks(run) },
        );
        return { value: rows, rows: rows.length };
      },
    );
    const availability = await track('singular.availability', { required: false }, async (run) => {
      const a = await fetchDataAvailability(endDate, { onEvent: singularHooks(run) });
      return { value: a, rows: a.pending.length };
    });
    return { main: main as SingularRow[], daily, previous, availability };
  })();

  // Built lazily INSIDE a tracked source, so bad Google credentials are a
  // recorded failure of that source, not a crash of the whole run.
  let ga4Client: ReturnType<typeof google.analyticsdata> | null = null;
  const ga4Api = () => (ga4Client ??= google.analyticsdata({ version: 'v1beta', auth: getGoogleAuth() }));
  const hostFilter = {
    filter: { fieldName: 'hostName', stringFilter: { matchType: 'ENDS_WITH', value: site.domain } },
  };

  const ga4ChannelsP = track('ga4.channels', { required: false, skip: ga4Skip }, async () => {
    const res = await ga4Api().properties.runReport({
      property: `properties/${propertyId}`,
      requestBody: {
        dateRanges: [{ startDate, endDate }],
        // FIRST-user source: pcn is a first touch (see singular-lib.ts).
        dimensions: [{ name: 'firstUserSource' }],
        metrics: [{ name: 'newUsers' }, { name: `keyEvents:${keyEvent}` }],
        // Other hosts (previews, localhost, sister sites) can report into the same property.
        dimensionFilter: hostFilter,
        limit: '1000',
      },
    });
    const rows = res.data.rows ?? [];
    if ((res.data.rowCount ?? 0) > rows.length) throw new Error(`GA4 truncated: ${res.data.rowCount} sources, ${rows.length} returned`);
    return {
      value: ga4ByChannel(
        rows.map((r) => ({
          source: r.dimensionValues?.[0]?.value ?? '',
          newUsers: Number(r.metricValues?.[0]?.value ?? 0) || 0,
          storeTaps: Number(r.metricValues?.[1]?.value ?? 0) || 0,
        })),
      ),
      rows: rows.length,
    };
  });

  const ga4PagesP = track('ga4.landing-pages', { required: false, skip: ga4Skip }, async () => {
    const res = await ga4Api().properties.runReport({
      property: `properties/${propertyId}`,
      requestBody: {
        dateRanges: [{ startDate, endDate }],
        dimensions: [{ name: 'landingPage' }],
        metrics: [{ name: 'sessions' }, { name: `keyEvents:${keyEvent}` }],
        dimensionFilter: hostFilter,
        orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
        limit: '1000',
      },
    });
    if ((res.data.rowCount ?? 0) > (res.data.rows ?? []).length) {
      throw new Error(`GA4 truncated: ${res.data.rowCount} landing pages, ${(res.data.rows ?? []).length} returned`);
    }
    const rows = (res.data.rows ?? []).map((r) => ({
      page: r.dimensionValues?.[0]?.value ?? '',
      sessions: Number(r.metricValues?.[0]?.value ?? 0) || 0,
      storeTaps: Number(r.metricValues?.[1]?.value ?? 0) || 0,
    }));
    return { value: rows, rows: rows.length };
  });

  // SESSION source, the counterpart to the first-user query above: return visits, second
  // touches (a referral link shared on a site people did not first arrive from) and bots.
  const ga4SessionsP = track('ga4.session-sources', { required: false, skip: ga4Skip }, async () => {
    const res = await ga4Api().properties.runReport({
      property: `properties/${propertyId}`,
      requestBody: {
        dateRanges: [{ startDate, endDate }],
        dimensions: [{ name: 'sessionSource' }, { name: 'landingPage' }],
        metrics: [{ name: 'sessions' }, { name: 'engagedSessions' }, { name: `keyEvents:${keyEvent}` }],
        dimensionFilter: hostFilter,
        limit: '10000',
      },
    });
    const rows = res.data.rows ?? [];
    if ((res.data.rowCount ?? 0) > rows.length) throw new Error(`GA4 truncated: ${res.data.rowCount} source × page rows, ${rows.length} returned`);
    return {
      value: rows.map((r) => ({
        source: r.dimensionValues?.[0]?.value ?? '',
        page: r.dimensionValues?.[1]?.value ?? '',
        sessions: Number(r.metricValues?.[0]?.value ?? 0) || 0,
        engagedSessions: Number(r.metricValues?.[1]?.value ?? 0) || 0,
        storeTaps: Number(r.metricValues?.[2]?.value ?? 0) || 0,
      })),
      rows: rows.length,
    };
  });

  const gscTotalP = track('gsc.total', { required: false, skip: gscSkip }, async () => {
    const rows = await querySearchAnalytics({ siteUrl: gscUrl, startDate, endDate, dimensions: ['date'] });
    return { value: rows.reduce((t, r) => t + r.clicks, 0), rows: rows.length };
  });

  const gscPagesP = track('gsc.pages', { required: false, skip: gscSkip }, async () => {
    const rows = await querySearchAnalytics({ siteUrl: gscUrl, startDate, endDate, dimensions: ['page'], rowLimit: 25000 });
    // GSC has no total-row count; a full page means there may be more.
    if (rows.length >= 25000) throw new Error('GSC returned the 25,000-row maximum; page clicks may be truncated');
    return {
      value: rows.map((r) => ({ page: r.keys[0] ?? '', clicks: r.clicks, impressions: r.impressions })),
      rows: rows.length,
    };
  });

  const [sg, ga4, ga4Pages, ga4Sessions, gscClicks, gscPages] = await Promise.all([
    singularChain,
    ga4ChannelsP as Promise<Ga4ChannelRow[] | null>,
    ga4PagesP,
    ga4SessionsP,
    gscTotalP,
    gscPagesP,
  ]);

  // ── Analytics ───────────────────────────────────────────────────────────
  const split = splitSingularRows(sg.main, catalog);
  const website = sumAggs(aggregateBy(sg.main, (r) => (isWebsiteSource(r.source) ? 'web' : undefined), catalog).values(), catalog);
  const organicMap = aggregateBy(sg.main, (r) => (String(r.source) === 'Organic' ? 'organic' : undefined), catalog);
  const organic = organicMap.get('organic') ?? null;
  const funnel = buildWebFunnel(ga4, resolveChannelRegistrations(split.website, sg.main, endDate, today, catalog));

  const sumWeb = (rows: SingularRow[] | null, metric: string) =>
    rows ? rows.filter((r) => isWebsiteSource(r.source)).reduce((t, r) => t + (Number(r[metric]) || 0), 0) : null;
  const priorBlock =
    sg.previous || prior.coverage === 'none'
      ? {
          window: prior,
          clicks: delta(website.clicks, sumWeb(sg.previous, 'tracker_clicks')),
          installs: delta(website.installs, sumWeb(sg.previous, 'tracker_installs')),
        }
      : null;

  const gaps: string[] = sources
    .filter((s) => s.state !== 'ok' && !s.benign)
    .map((s) => `${s.source} ${s.state}: ${s.detail ?? ''}`.trim());

  const manifest: RunManifest = {
    runId,
    generatedAt: new Date().toISOString(),
    gitSha: gitSha(),
    node: process.version,
    command: 'npm run singular',
    args: { site: siteId, start: args.start ?? null, end: args.end ?? null, json: asJson, logJson, out: outDir ?? null },
    window: { start: startDate, end: endDate, requestedStart, clamped, today },
    thresholds: {
      tapCheckMinEvents: TAP_CHECK_MIN_EVENTS,
      tapCheckTolerance: TAP_CHECK_TOLERANCE,
      websiteLinkLiveFrom: dates.websiteLinkLiveFrom,
      serverAttributionFrom: dates.serverAttributionFrom,
      sdkLiveFrom: dates.sdkLiveFrom ?? 'unset',
      eventsTrackedFrom: dates.eventsTrackedFrom ?? 'unset',
      keyEvent,
    },
    sources,
    dataAvailability: sg.availability,
    totalMs: Date.now() - runStarted,
  };
  const health = runHealth(sources, ['singular.cohorts'], {
    lastDayIncomplete: sg.availability !== null && !sg.availability.allAvailable,
  });

  const input: ReportInput = {
    siteName: site.displayName,
    keyEvent,
    conversionsReliableFrom: attribution.conversionsReliableFrom ?? null,
    skipLandingPrefixes: attribution.skipLandingPrefixes,
    dates,
    manifest,
    health,
    gaps,
    funnel,
    split,
    gscClicks,
    activation: {
      website: activation(website, endDate, today, catalog),
      organic: organic ? activation(organic, endDate, today, catalog) : null,
    },
    retention: catalog.retainedUsersId
      ? {
          website: retention(website, endDate, today),
          organic: organic ? retention(organic, endDate, today) : null,
        }
      : null,
    websiteInstalls: website.installs,
    organicInstalls: organic?.installs ?? null,
    breakdowns: {
      campaign: breakdown(sg.main, 'tracker_sub_campaign_name', catalog),
      country: breakdown(sg.main, 'country_field', catalog),
      os: breakdown(sg.main, 'os', catalog),
    },
    daily: sg.daily ? dailySeries(sg.daily, startDate, endDate) : null,
    prior: priorBlock,
    landingPages: ga4Pages ? joinLandingPages(ga4Pages, gscPages) : null,
    sessionSources: ga4Sessions
      ? sessionSources(ga4Sessions, ga4 ? new Map(ga4.map((c) => [c.channel, c.newUsers])) : null)
      : null,
  };

  if (asJson) {
    console.log(JSON.stringify(input, null, 2));
    log('run.done', { health, ms: manifest.totalMs, wrote: [] });
    return;
  }

  // Named by WINDOW, so two runs for different windows on one day do not overwrite each other.
  const stamp = `${startDate}_${endDate}`;
  const seedDir = resolve(getSiteDir(siteId), 'singular-snapshots');
  mkdirSync(seedDir, { recursive: true });
  const seedJson = JSON.stringify(input, null, 2) + '\n';
  const dated = join(seedDir, `${stamp}.json`);
  writeFileSync(dated, seedJson);
  // latest.json is "the most recent COMPLETE picture": a degraded run must not replace one that was whole.
  const promote = health === 'ok';
  if (promote) writeFileSync(join(seedDir, 'latest.json'), seedJson);

  const md = renderReport(input);
  const researchDir = resolve(getSiteDir(siteId), 'research');
  mkdirSync(researchDir, { recursive: true });
  const primary = resolve(researchDir, `singular-funnel-${stamp}.md`);
  writeFileSync(primary, md);
  const wrote = [primary, dated];
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    const copy = resolve(outDir, `${siteId}-singular-funnel-${stamp}.md`);
    writeFileSync(copy, md);
    wrote.push(copy);
  }
  log('run.done', { health, ms: manifest.totalMs, wrote, latestPromoted: promote });

  if (!logJson) {
    const t = funnel.totals;
    const v = (n: number | null) => (n === null ? 'n/a' : String(n));
    console.log(chalk.green(`\nReport: ${primary}`));
    if (!promote) console.log(chalk.dim(`latest.json left unchanged (run ${health}); this run is in ${dated}`));
    console.log(
      chalk.bold(
        `\n${v(t.newUsers)} new users → ${v(t.storeTaps)} store taps → ${t.clicks} link clicks → ${t.installs} installs → ${v(t.registrations)} registered (7d)`,
      ),
    );
    for (const r of funnel.rows.slice(0, 12)) {
      console.log(
        `  ${r.channel.slice(0, 22).padEnd(23)} ${v(r.newUsers).padStart(6)} users  ${v(r.storeTaps).padStart(5)} taps  ` +
          `${String(r.clicks).padStart(5)} clicks  ${String(r.installs).padStart(4)} installs  ${chalk.dim(r.tapCheck)}`,
      );
    }
    const colour = health === 'ok' ? chalk.green : chalk.yellow;
    console.log(colour(`\nhealth ${health} · run ${runId} · ${(manifest.totalMs / 1000).toFixed(1)}s\n`));
  }
}

main().catch((err) => {
  log('run.failed', { error: String(err?.message ?? err), ms: Date.now() - runStarted, sources });
  console.error(chalk.red(err?.stack ?? err));
  process.exit(1);
});
