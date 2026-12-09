#!/usr/bin/env tsx
/**
 * Singular campaign spend → installs → optional backend clean users. OPTIONAL connector: needs SINGULAR_API_KEY.
 * Methodology and validation steps: docs/sources/paid-attribution.md.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { fetchDataAvailability, fetchSingularReport } from '../../shared/lib/singular.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';
import { campaignReturns, parseBackendCsv, parsePlatformCsv } from '../singular-paid-report.js';

const { values } = parseArgs({ options: {
  site: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' },
  'backend-csv': { type: 'string' }, 'platform-csv': { type: 'string' },
}, strict: true });
const site = getSite((values.site as string | undefined) || DEFAULT_SITE_ID);
const singularApp = site.analytics.attribution?.singularAppName || site.displayName;
const dayBefore = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const start = String(values.start ?? dayBefore(28));
const end = String(values.end ?? dayBefore(1));
if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end || end > dayBefore(1)) {
  throw new Error('Use a valid --start and --end through yesterday.');
}
const backendPath = values['backend-csv'] ? resolve(String(values['backend-csv'])) : null;
const platformPath = values['platform-csv'] ? resolve(String(values['platform-csv'])) : null;
const backend = backendPath ? parseBackendCsv(readFileSync(backendPath, 'utf8')) : null;
const platform = platformPath ? parsePlatformCsv(readFileSync(platformPath, 'utf8')) : null;
const mature7d = end <= dayBefore(8);

const money = (n: number | null) => n === null ? 'n/a' : n.toFixed(2);
const integer = (n: number | null) => n === null ? 'n/a' : n.toLocaleString('en-US');
const ratio = (n: number | null) => n === null ? 'n/a' : `${n.toFixed(2)}×`;
const safe = (s: string) => s.replaceAll('|', '/').replaceAll('\n', ' ');

async function main(): Promise<void> {
  const rows = await fetchSingularReport({
    startDate: start, endDate: end,
    dimensions: ['app', 'source', 'unified_campaign_id', 'unified_campaign_name'],
    metrics: ['adn_cost', 'custom_clicks', 'custom_installs'],
    cohortMetrics: ['revenue'], cohortPeriods: ['7d'],
  });
  if (rows.length === 0) throw new Error(`Singular returned no combined report rows for ${start} to ${end}; refusing to report zero spend.`);
  const appRows = rows.filter((row) => row.app === singularApp);
  if (appRows.length === 0) throw new Error(`Singular returned no ${singularApp} rows; check the app name (analytics.attribution.singularAppName) or API key scope before reporting zero spend.`);
  const availability = await fetchDataAvailability(end);
  const joined = campaignReturns(appRows, backend, platform, mature7d);
  const campaigns = joined.campaigns;
  const costRows = campaigns.filter((row) => row.cost !== null && row.cost > 0);
  const cost = costRows.reduce((n, row) => n + (row.cost ?? 0), 0);
  const withInstalls = costRows.filter((row) => row.installs !== null && row.installs > 0);
  const withClean = costRows.filter((row) => row.cleanUsers !== null && row.cleanUsers > 0);
  const generatedAt = new Date().toISOString();
  const backendSqlName = `backend-clean-campaigns-${start}_${end}.sql`;
  const report = [
    '# Paid acquisition return: Singular campaign cohorts', '',
    `Generated ${generatedAt}. Window: ${start} to ${end}. Singular combined-report cost is the account reporting currency; this report does not convert currencies.`,
    '', '## Readout', '',
    `- Singular returned ${campaigns.length} app/source/campaign groups; ${costRows.length} have spend above zero, totalling ${money(cost)} in the Singular account reporting currency. ${availability.allAvailable ? 'Singular marks the end date processed.' : `End-date availability is pending: ${availability.pending.join(', ') || 'unknown source'}. Treat current totals as provisional.`}`,
    `- Cost per install is ${withInstalls.length ? 'shown only for campaigns with both cost and attributed installs' : 'unavailable: no cost-bearing campaign has attributed installs in this window'}.`,
    `- Cost per clean user is ${backend ? (withClean.length ? 'shown where a campaign ID matches the backend export' : 'unavailable: no cost-bearing campaign matches a backend clean-user cohort') : 'unavailable until a backend campaign cohort CSV is supplied'}. Daily sitewide clean-user totals cannot be allocated to a campaign.`,
    `- Seven-day ROAS is ${mature7d ? 'shown only where Singular reports actual revenue' : 'unavailable because the newest install cohort has not completed seven days'}. Reward payouts and other variable costs are not included, so ROAS is not contribution margin.`,
    '', '## Campaigns', '',
    '| Source | Campaign ID | Campaign | Cost¹ | Clicks | Installs | CPI¹ | Backend users | Clean users | Cost / clean user¹ | 7d revenue¹ | 7d ROAS | Checks |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
    ...campaigns.map((row) => `| ${safe(row.source)} | ${safe(row.campaignId || 'n/a')} | ${safe(row.name)} | ${money(row.cost)} | ${integer(row.clicks)} | ${integer(row.installs)} | ${money(row.cpi)} | ${integer(row.backendUsers)} | ${integer(row.cleanUsers)} | ${money(row.cleanCac)} | ${money(row.revenue7d)} | ${ratio(row.roas7d)} | ${row.checks.join('; ') || '—'} |`),
    ...(campaigns.length ? [] : ['| No campaign rows returned | — | — | — | — | — | — | — | — | — | — | — | — |']),
    '', '¹ Amounts are in the Singular account reporting currency, which this script does not independently verify or convert. The combined Singular report supplies cost and a deduplicated install metric on a unified campaign key. Its totals can differ from the tracker-only website funnel, ad-platform installs, and App Store first-time downloads. These measures must not be added together. A zero-spend row is context, not a paid CAC denominator.',
    '', '## Validation', '',
    platform
      ? `Ad-platform comparison supplied for ${platform.length} campaign(s). ${joined.unmatchedPlatform.length} did not match a Singular campaign ID. A cost gap above 5% is flagged in the table; check date range, reporting currency, tax, and account scope before interpreting it.`
      : 'No ad-platform campaign export was supplied. Singular spend has not yet been independently reconciled against a new Meta, Google, or TikTok campaign export.',
    backend
      ? `Backend campaign export supplied for ${backend.length} campaign(s). ${joined.unmatchedBackend.length} did not match Singular by network and campaign ID. Counts use each user’s current quality state in your own database and may change after review.`
      : `No backend campaign export was supplied. Run [the aggregate backend query](${backendSqlName}) for this exact window, export its results as CSV, and rerun with \`--backend-csv\`.`,
    ...(joined.unmatchedBackend.length ? ['', `Unmatched backend IDs: ${joined.unmatchedBackend.map((r) => `${safe(r.source)}/${safe(r.campaignId)}`).join(', ')}.`] : []),
    ...(joined.unmatchedPlatform.length ? ['', `Unmatched platform IDs: ${joined.unmatchedPlatform.map((r) => `${safe(r.source)}/${safe(r.campaignId)}`).join(', ')}.`] : []),
    '', 'Website campaigns need `utm_source`, `utm_medium`, `utm_campaign`, and a stable `utm_id` on the landing URL. The website carries `utm_id` to Singular `pcid` when the visitor taps a store CTA. Direct-to-app campaigns use the existing Singular partner integrations.',
    '', 'No campaign in this report is proof of incremental acquisition. Use a holdout to measure lift.', '',
  ].join('\n');
  const siteDir = getSiteDir(site.id);
  const researchDir = join(siteDir, 'research');
  const snapshotDir = join(siteDir, 'singular-paid-snapshots');
  mkdirSync(researchDir, { recursive: true });
  mkdirSync(snapshotDir, { recursive: true });
  const backendSql = readFileSync(resolve(import.meta.dirname, '../sql/backend-clean-campaigns.sql'), 'utf8')
    .replaceAll('{{START}}', start).replaceAll('{{END}}', end);
  writeFileSync(join(researchDir, backendSqlName), backendSql);
  const snapshot = { manifest: { generatedAt, window: { start, end }, backendCsv: backendPath, platformCsv: platformPath },
    availability, revenueMature: mature7d, totals: { cost, costCampaigns: costRows.length, cpiCampaigns: withInstalls.length, cleanCacCampaigns: withClean.length }, ...joined };
  const snapshotText = JSON.stringify(snapshot, null, 2) + '\n';
  writeFileSync(join(snapshotDir, `${start}_${end}.json`), snapshotText);
  writeFileSync(join(snapshotDir, 'latest.json'), snapshotText);
  const output = join(researchDir, `singular-paid-${start}_${end}.md`);
  writeFileSync(output, report);
  console.log(`Wrote ${output}`);
  console.log(`Singular spend ${money(cost)} across ${costRows.length} campaign(s); clean CAC available for ${withClean.length}.`);
}

main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
