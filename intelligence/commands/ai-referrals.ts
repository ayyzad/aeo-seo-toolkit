#!/usr/bin/env tsx
/** Diagnose which sources, pages, and events drive AI assistant referrals in GA4. */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { google } from 'googleapis';
import { AI_ASSISTANT_SOURCE_RE } from '../../shared/lib/ga4.js';
import { getGoogleAuth } from '../../shared/lib/google-auth.js';
import { ga4PropertyId } from '../../shared/sites/analytics.js';
import { getSite } from '../../shared/sites/registry.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';

const DAY_MS = 86_400_000;
const { values: args } = parseArgs({
  options: {
    site: { type: 'string', default: DEFAULT_SITE_ID },
    end: { type: 'string' },
    days: { type: 'string', default: '28' },
    output: { type: 'string' },
    'soft-fail': { type: 'boolean', default: false },
  },
  strict: true,
});

function iso(day: Date): string { return day.toISOString().slice(0, 10); }
function shift(day: string, count: number): string { return iso(new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY_MS)); }
function number(value: string | null | undefined): number { return Number(value ?? 0); }
function signed(value: number): string { return `${value >= 0 ? '+' : ''}${value}`; }
function table(headers: string[], rows: Array<Array<string | number>>): string {
  return [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map((row) => `| ${row.join(' | ')} |`)].join('\n');
}

async function main(): Promise<void> {
  const site = getSite(String(args.site));
  const propertyId = ga4PropertyId(site);
  const keyEvent = site.analytics.primaryKeyEvent;
  const countryLabel = 'markets';
  const eventCaveat = 'These are event counts, not unique leads or paying customers.';
  if (!propertyId) throw new Error(`No GA4 property configured for ${site.id}`);
  const days = Number(args.days);
  if (!Number.isInteger(days) || days < 7 || days > 90) throw new Error('--days must be an integer from 7 to 90');
  const end = args.end ? String(args.end) : shift(iso(new Date()), -2);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end) || Number.isNaN(Date.parse(`${end}T00:00:00Z`))) throw new Error('--end must be YYYY-MM-DD');
  const current = { startDate: shift(end, 1 - days), endDate: end };
  const prior = { startDate: shift(current.startDate, -days), endDate: shift(current.startDate, -1) };
  const client = google.analyticsdata({ version: 'v1beta', auth: getGoogleAuth() });
  const sourceFilter = { filter: { fieldName: 'sessionSource', stringFilter: { matchType: 'PARTIAL_REGEXP', value: AI_ASSISTANT_SOURCE_RE, caseSensitive: false } } };
  const channelFilter = { filter: { fieldName: 'sessionDefaultChannelGroup', stringFilter: { matchType: 'EXACT', value: 'AI Assistant' } } };

  async function query(window: { startDate: string; endDate: string }, dimensions: string[], metrics: string[], filter?: object, limit = 1000) {
    const response = await client.properties.runReport({
      property: `properties/${propertyId}`,
      requestBody: {
        dateRanges: [window], dimensions: dimensions.map((name) => ({ name })), metrics: metrics.map((name) => ({ name })),
        ...(filter ? { dimensionFilter: filter } : {}),
        limit: String(limit),
      },
    });
    const rows = response.data.rows ?? [];
    if ((response.data.rowCount ?? rows.length) > rows.length) throw new Error(`GA4 truncated ${dimensions.join(' × ')}: ${response.data.rowCount} rows`);
    return rows.map((row) => ({ dims: (row.dimensionValues ?? []).map((item) => item.value ?? ''), values: (row.metricValues ?? []).map((item) => number(item.value)) }));
  }
  const sourceRows = await Promise.all([query(prior, ['sessionSource'], ['sessions', 'engagedSessions', 'keyEvents'], sourceFilter), query(current, ['sessionSource'], ['sessions', 'engagedSessions', 'keyEvents'], sourceFilter)]);
  const pageRows = await Promise.all([query(prior, ['landingPagePlusQueryString'], ['sessions', 'engagedSessions', 'keyEvents'], sourceFilter), query(current, ['landingPagePlusQueryString'], ['sessions', 'engagedSessions', 'keyEvents'], sourceFilter)]);
  const [sourcePage, daily, geo, device, events, channel, siteTotals, monthlySources, geoSource, geoCta, sourceMedium, hostNames, referrers, dailyCta, allDailyCta] = await Promise.all([
    query(current, ['sessionSource', 'landingPagePlusQueryString'], ['sessions', 'engagedSessions', 'keyEvents'], sourceFilter),
    query(current, ['date', 'sessionSource'], ['sessions'], sourceFilter),
    query(current, ['country'], ['sessions'], sourceFilter),
    query(current, ['deviceCategory'], ['sessions'], sourceFilter),
    query(current, ['eventName'], ['eventCount', 'keyEvents'], sourceFilter),
    query(current, ['sessionSource'], ['sessions'], channelFilter),
    Promise.all([query(prior, [], ['sessions']), query(current, [], ['sessions'])]),
    query({ startDate: shift(end, -364), endDate: end }, ['yearMonth', 'sessionSource'], ['sessions'], sourceFilter),
    query(current, ['country', 'sessionSource'], ['sessions'], sourceFilter),
    query(current, ['country', 'eventName'], ['eventCount'], { andGroup: { expressions: [sourceFilter, { filter: { fieldName: 'eventName', stringFilter: { matchType: 'EXACT', value: keyEvent } } }] } }),
    query(current, ['sessionSource', 'sessionMedium', 'sessionDefaultChannelGroup'], ['sessions'], sourceFilter),
    query(current, ['hostName'], ['sessions'], sourceFilter),
    query(current, ['sessionSource', 'pageReferrer'], ['eventCount'], { andGroup: { expressions: [sourceFilter, { filter: { fieldName: 'eventName', stringFilter: { matchType: 'EXACT', value: 'page_view' } } }] } }),
    query(current, ['date', 'country'], ['eventCount'], { andGroup: { expressions: [sourceFilter, { filter: { fieldName: 'eventName', stringFilter: { matchType: 'EXACT', value: keyEvent } } }] } }),
    query(current, ['date'], ['eventCount'], { filter: { fieldName: 'eventName', stringFilter: { matchType: 'EXACT', value: keyEvent } } }),
  ]);

  const aggregate = (rows: typeof sourceRows[number], normalize: (value: string) => string = (value) => value) => {
    const sums = new Map<string, number[]>();
    for (const row of rows) {
      const key = normalize(row.dims[0]);
      const priorValues = sums.get(key) ?? row.values.map(() => 0);
      row.values.forEach((value, index) => { priorValues[index] += value; });
      sums.set(key, priorValues);
    }
    return sums;
  };
  const pathOnly = (value: string) => value.split('?')[0] || '/';
  const sources = sourceRows.map((rows) => aggregate(rows));
  const pages = pageRows.map((rows) => aggregate(rows, pathOnly));
  const sum = (rows: typeof sourceRows[number]) => rows.reduce((total, row) => total + row.values[0], 0);
  const priorAi = sum(sourceRows[0]);
  const currentAi = sum(sourceRows[1]);
  const priorSite = siteTotals[0][0]?.values[0] ?? 0;
  const currentSite = siteTotals[1][0]?.values[0] ?? 0;
  const share = (ai: number, all: number) => all ? `${(ai / all * 100).toFixed(1)}%` : 'n/a';
  const ranked = (left: Map<string, number[]>, right: Map<string, number[]>, n = 20) => [...new Set([...left.keys(), ...right.keys()])]
    .map((key) => ({ key, before: left.get(key)?.[0] ?? 0, after: right.get(key)?.[0] ?? 0, engaged: right.get(key)?.[1] ?? 0, keyEvents: right.get(key)?.[2] ?? 0 }))
    .sort((a, b) => b.after - a.after || b.after - b.before - (a.after - a.before)).slice(0, n);
  const sourceRank = ranked(sources[0], sources[1]);
  const pageRank = ranked(pages[0], pages[1]);
  const monthMap = new Map<string, Map<string, number>>();
  for (const row of monthlySources) {
    const [month, source] = row.dims;
    const values = monthMap.get(month) ?? new Map<string, number>();
    values.set(source, (values.get(source) ?? 0) + row.values[0]);
    monthMap.set(month, values);
  }
  const monthRows = [...monthMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, values]) => [`${month.slice(0, 4)}-${month.slice(4)}`, [...values.values()].reduce((total, value) => total + value, 0), [...values.entries()].sort((a, b) => b[1] - a[1]).map(([source, sessions]) => `${source}: ${sessions}`).join(', ')]);
  const dailyRows = [...daily].sort((a, b) => a.dims[0].localeCompare(b.dims[0])).map((row) => [`${row.dims[0].slice(0, 4)}-${row.dims[0].slice(4, 6)}-${row.dims[0].slice(6)}`, row.dims[1], row.values[0]]);
  const rawPaths = pageRows[1].filter((row) => row.dims[0].includes('?')).sort((a, b) => b.values[0] - a.values[0]).slice(0, 15);
  const channelOnly = channel.filter((row) => !new RegExp(AI_ASSISTANT_SOURCE_RE, 'i').test(row.dims[0]));
  const countryNames: Record<string, string> = { usa: 'United States', can: 'Canada' };
  const targetCountries = new Set(site.analytics.storeCountries.map((country) => countryNames[country] ?? country));
  const targetSessions = geo.filter((row) => targetCountries.has(row.dims[0])).reduce((total, row) => total + row.values[0], 0);
  const targetCta = geoCta.filter((row) => targetCountries.has(row.dims[0])).reduce((total, row) => total + row.values[0], 0);
  const allAiCta = geoCta.reduce((total, row) => total + row.values[0], 0);
  const topPages = pageRank.slice(0, 3);
  const topPageSessions = topPages.reduce((total, row) => total + row.after, 0);
  const lastAiCta = [...dailyCta].sort((a, b) => b.dims[0].localeCompare(a.dims[0]))[0]?.dims[0];
  const lastAllCta = [...allDailyCta].sort((a, b) => b.dims[0].localeCompare(a.dims[0]))[0]?.dims[0];
  const chatgptPrior = sources[0].get('chatgpt.com')?.[0] ?? 0;
  const chatgptCurrent = sources[1].get('chatgpt.com')?.[0] ?? 0;

  const markdown = [
    `# ${site.displayName} AI referral diagnostic`, '',
    `Generated ${new Date().toISOString()}. GA4 session-source definition uses the same assistant regex as the historical health trend. Current: ${current.startDate}–${current.endDate}; prior: ${prior.startDate}–${prior.endDate}. Both are ${days} complete days.`, '',
    '## Key findings', '',
    `- AI-sourced sessions moved ${priorAi} → ${currentAi} (${signed(currentAi - priorAi)}${priorAi ? `, ${((currentAi / priorAi - 1) * 100).toFixed(0)}%` : ''}) while all-site sessions moved ${priorSite} → ${currentSite}. AI share of site sessions moved ${share(priorAi, priorSite)} → ${share(currentAi, currentSite)}.`,
    `- ChatGPT accounts for ${signed(chatgptCurrent - chatgptPrior)} of the ${signed(currentAi - priorAi)} net AI-session change (${chatgptPrior} → ${chatgptCurrent}). The three largest current landing paths (${topPages.map((row) => row.key).join(', ')}) received ${topPageSessions} of ${currentAi} AI sessions.`,
    `- ${targetSessions} of ${currentAi} AI sessions came from configured ${countryLabel} (${[...targetCountries].join(', ')}). ${targetCta} of ${allAiCta} ${keyEvent} events came from those countries. ${eventCaveat}`,
    ...(lastAiCta && lastAllCta ? [`- The last AI-sourced ${keyEvent} event in this window was ${lastAiCta.slice(0, 4)}-${lastAiCta.slice(4, 6)}-${lastAiCta.slice(6)}; the same event continued across all channels through ${lastAllCta.slice(0, 4)}-${lastAllCta.slice(4, 6)}-${lastAllCta.slice(6)}.`] : []), '',
    '## Volume and share', '',
    table(['Metric', 'Prior', 'Current', 'Change'], [
      ['AI referral sessions', priorAi, currentAi, signed(currentAi - priorAi)],
      ['All site sessions', priorSite, currentSite, signed(currentSite - priorSite)],
      ['AI share of site sessions', share(priorAi, priorSite), share(currentAi, currentSite), ''],
    ]), '',
    '## Source contribution', '',
    table(['GA4 session source', 'Prior sessions', 'Current sessions', 'Change', 'Engaged sessions', 'Key events'], sourceRank.map((row) => [row.key, row.before, row.after, signed(row.after - row.before), row.engaged, row.keyEvents])), '',
    '## Landing page contribution', '',
    'Query strings are removed when grouping landing paths; variants appear below.', '',
    table(['Landing path', 'Prior sessions', 'Current sessions', 'Change', 'Engaged sessions', 'Key events'], pageRank.map((row) => [row.key, row.before, row.after, signed(row.after - row.before), row.engaged, row.keyEvents])), '',
    '## Current source × landing page', '',
    table(['Session source', 'Landing path', 'Sessions', 'Engaged', 'Key events'], sourcePage.sort((a, b) => b.values[0] - a.values[0]).slice(0, 25).map((row) => [row.dims[0], row.dims[1], ...row.values])), '',
    '## Monthly source history', '',
    table(['Month', 'AI sessions', 'Sources'], monthRows), '',
    '## Current daily arrivals', '',
    table(['Date', 'Source', 'Sessions'], dailyRows), '',
    '## Geography and device', '',
    table(['Country', 'Sessions'], geo.sort((a, b) => b.values[0] - a.values[0]).map((row) => [row.dims[0], row.values[0]])), '',
    table(['Device', 'Sessions'], device.sort((a, b) => b.values[0] - a.values[0]).map((row) => [row.dims[0], row.values[0]])), '',
    '### Country × source', '',
    table(['Country', 'Session source', 'Sessions'], geoSource.sort((a, b) => b.values[0] - a.values[0]).map((row) => [row.dims[0], row.dims[1], row.values[0]])), '',
    `### ${keyEvent} events by country`, '',
    table(['Country', 'Conversion events'], geoCta.sort((a, b) => b.values[0] - a.values[0]).map((row) => [row.dims[0], row.values[0]])), '',
    table(['Date', 'Country', 'Conversion events'], dailyCta.sort((a, b) => a.dims[0].localeCompare(b.dims[0])).map((row) => [`${row.dims[0].slice(0, 4)}-${row.dims[0].slice(4, 6)}-${row.dims[0].slice(6)}`, row.dims[1], row.values[0]])), '',
    '### All-channel conversion event check', '',
    table(['Date', 'All-channel conversion events'], allDailyCta.sort((a, b) => a.dims[0].localeCompare(b.dims[0])).map((row) => [`${row.dims[0].slice(0, 4)}-${row.dims[0].slice(4, 6)}-${row.dims[0].slice(6)}`, row.values[0]])), '',
    '## Events in AI-sourced sessions', '',
    `${eventCaveat} Key events may count multiple times per session.`, '',
    table(['Event', 'Event count', 'Key events'], events.sort((a, b) => b.values[0] - a.values[0]).map((row) => [row.dims[0], ...row.values])), '',
    '## Attribution checks', '',
    `GA4's AI Assistant channel includes ${channel.reduce((total, row) => total + row.values[0], 0)} sessions in the current window. Sources outside the stable historical regex: ${channelOnly.length ? channelOnly.map((row) => `${row.dims[0]} (${row.values[0]})`).join(', ') : 'none'}.`, '',
    table(['Source', 'Medium', 'GA4 channel', 'Sessions'], sourceMedium.sort((a, b) => b.values[0] - a.values[0]).map((row) => [...row.dims, row.values[0]])), '',
    table(['Host name', 'Sessions'], hostNames.sort((a, b) => b.values[0] - a.values[0]).map((row) => [row.dims[0], row.values[0]])), '',
    '### Page-view referrers', '',
    'These are event-level referrers for page views, not the original assistant answer or a session-level source. Internal navigation can appear here.', '',
    table(['Session source', 'Page referrer', 'Page views'], referrers.sort((a, b) => b.values[0] - a.values[0]).slice(0, 20).map((row) => [row.dims[0], row.dims[1], row.values[0]])), '',
    rawPaths.length ? table(['Landing URL with query string', 'Sessions'], rawPaths.map((row) => [row.dims[0], row.values[0]])) : 'No query-string landing variants in the current window.', '',
    '## What to check next', '',
    `1. Repeat this equal-window source × landing × country check weekly. Evaluate ${keyEvent} events in the configured ${countryLabel} alongside session growth.`,
    '2. Spot-check live assistant answers for the themes behind the leading landing pages. Record whether the site is cited and which URL appears; a prompt-panel scan tests visibility but cannot identify the exact prompts behind these GA4 sessions.',
    `3. Reconcile GA4 ${keyEvent} events with your own order or form-submission records in the same date window. Keep repeat submissions and session-source attribution differences visible.`,
    '4. Inspect available raw web or CDN referrer logs if exact inbound paths matter. Many visits here have no page-level referrer in GA4, and GA4 does not expose the user prompt or assistant answer.', '',
    'Source and landing-page rows are observational, not proof that a specific page edit caused the referral. [GA4 dimension definitions](https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema).', '',
  ].join('\n');
  if (args.output) {
    const output = resolve(String(args.output));
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, markdown);
    console.log(`Wrote ${output}`);
  } else {
    console.log(markdown);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  if (args['soft-fail']) {
    console.log(`# AI referral diagnostic\n\nStatus: degraded. GA4 drilldown unavailable: ${message.slice(0, 240)}\n`);
  } else {
    console.error(message);
    process.exitCode = 1;
  }
});
