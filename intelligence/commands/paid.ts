/**
 * Paid Campaign Analysis — what the ad money bought, and whether it moved growth.
 *
 * Google Ads cost comes from the GA4 link. Meta has no native GA4 cost link, so
 * drop an Ads Manager CSV export at sites/<site>/paid/ and it gets folded in.
 *
 * Usage:
 *   npm run paid                                  # since 2025-01-01
 *   npm run paid -- --start 2026-01-01
 *   npm run paid -- --out ~/Desktop
 *   npm run paid -- --json
 *
 * Meta export: Ads Manager → Campaigns → Reports → Export CSV with columns
 * Campaign name, Amount spent, Impressions, Link clicks, Results.
 * Save as sites/<site>/paid/meta-ads-<yyyy-mm-dd>.csv
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { readFileSync, readdirSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { google } from 'googleapis';
import { DEFAULT_SITE_ID } from '../safe-args.js';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { getGoogleAuth } from '../../shared/lib/google-auth.js';
import { isGa4Configured, getKeyEventBreakdown } from '../../shared/lib/ga4.js';
import { ga4PropertyId } from '../../shared/sites/analytics.js';
import { formatRate, separable } from '../../shared/seo/proportion.js';
import {
  assertCostShape,
  judgeCampaign,
  buildChannelRates,
  organicBaseline,
  growthDuringSpend,
  qualityByMonth,
  parseMetaExport,
  metaCoverageGap,
  isConversionResult,
  type CampaignPerf,
  type GrowthMonth,
  type MetaRow,
} from '../paid-lib.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    start: { type: 'string' },
    out: { type: 'string' },
    json: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const startDate = String(args.start ?? '2025-01-01');
const asJson = Boolean(args.json);
const outDir = args.out ? String(args.out).replace(/^~/, homedir()) : undefined;

const num = (v: string | null | undefined) => (v == null || v === '' ? 0 : Number(v) || 0);

async function main() {
  const site = getSite(siteId);
  const propertyId = ga4PropertyId(site);
  if (!isGa4Configured(propertyId)) {
    console.error(chalk.red(`${site.id}: GA4 property id not set.`));
    process.exit(1);
  }
  const auth = getGoogleAuth();
  const prop = `properties/${propertyId}`;
  const data = google.analyticsdata({ version: 'v1beta', auth });
  const range = [{ startDate, endDate: 'yesterday' }];
  // A GA4 property can collect several hosts: sister sites, localhost and preview
  // URLs all report into it. Without this filter their users read as ours.
  const hostFilter = {
    filter: {
      fieldName: 'hostName',
      stringFilter: { matchType: 'ENDS_WITH' as const, value: site.domain },
    },
  };
  const withHost = (f: any) => (f ? { andGroup: { expressions: [hostFilter, f] } } : hostFilter);

  // GA4 rejects `hostName` alongside imported cost metrics — cost is joined at
  // campaign/date level and has no host. Those queries opt out; everything else
  // is scoped to this site.
  const run = (body: any, opts: { noHost?: boolean } = {}) =>
    data.properties.runReport({
      property: prop,
      requestBody: {
        dateRanges: range,
        ...body,
        ...(opts.noHost ? {} : { dimensionFilter: withHost(body.dimensionFilter) }),
      },
    });
  const rowsOf = (r: any) => r.data.rows ?? [];
  const dv = (r: any, i: number) => r.dimensionValues?.[i]?.value ?? '';
  const mv = (r: any, i: number) => num(r.metricValues?.[i]?.value);

  if (!asJson) console.log(chalk.dim(`Pulling paid history since ${startDate}…`));

  // ── Campaign performance. Cost against the campaign dimension ONLY. ─────
  assertCostShape('campaign');
  const campRes = await run({
    dimensions: [{ name: 'sessionCampaignName' }],
    metrics: [
      { name: 'advertiserAdCost' },
      { name: 'advertiserAdClicks' },
      { name: 'advertiserAdImpressions' },
      { name: 'sessions' },
      { name: 'sessionKeyEventRate' },
      { name: 'keyEvents' },
    ],
    orderBys: [{ metric: { metricName: 'advertiserAdCost' }, desc: true }],
    limit: '50',
  }, { noHost: true });
  const campaigns: CampaignPerf[] = rowsOf(campRes)
    .map((r: any) => ({
      campaign: dv(r, 0),
      cost: mv(r, 0),
      clicks: mv(r, 1),
      impressions: mv(r, 2),
      sessions: mv(r, 3),
      convertingSessions: Math.round(mv(r, 4) * mv(r, 3)),
      keyEvents: mv(r, 5),
    }))
    .filter((c: CampaignPerf) => c.cost > 0 || c.clicks > 0);

  // Daily cost, as the cross-check that caught the yearMonth inflation.
  assertCostShape('campaign+date');
  const dailyRes = await run({
    dimensions: [{ name: 'sessionCampaignName' }, { name: 'date' }],
    metrics: [{ name: 'advertiserAdCost' }],
    limit: '2000',
  }, { noHost: true });
  const dailyTotal = rowsOf(dailyRes).reduce((s: number, r: any) => s + mv(r, 0), 0);
  const campaignTotal = campaigns.reduce((s, c) => s + c.cost, 0);
  const spendByMonth = new Map<string, number>();
  const campaignsByMonth = new Map<string, Set<string>>();
  for (const r of rowsOf(dailyRes)) {
    const ym = dv(r, 1).slice(0, 6);
    spendByMonth.set(ym, (spendByMonth.get(ym) ?? 0) + mv(r, 0));
    if (mv(r, 0) > 0) {
      const set = campaignsByMonth.get(ym) ?? new Set<string>();
      set.add(dv(r, 0));
      campaignsByMonth.set(ym, set);
    }
  }

  // ── Channels ────────────────────────────────────────────────────────────
  const chRes = await run({
    dimensions: [{ name: 'sessionDefaultChannelGroup' }],
    metrics: [{ name: 'sessions' }, { name: 'sessionKeyEventRate' }],
    orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
    limit: '30',
  });
  const channels = buildChannelRates(
    rowsOf(chRes).map((r: any) => ({ channel: dv(r, 0), sessions: mv(r, 0), rate: mv(r, 1) })),
  );
  const baseline = organicBaseline(channels);

  // ── Growth, with the instrumentation boundary marked ────────────────────
  // The earliest key event that ACTUALLY FIRES over this window. Taking the
  // earliest configured one picks `purchase` (configured Oct 2025, never once
  // fired) and makes six months of missing instrumentation read as 0%.
  let trackingFrom = '';
  try {
    const breakdown = await getKeyEventBreakdown(startDate, new Date(Date.now() - 86400000).toISOString().slice(0, 10), propertyId);
    trackingFrom = breakdown
      .filter((k) => k.createdAt && k.eventCount > 0)
      .map((k) => k.createdAt)
      .sort()[0] ?? '';
  } catch {
    /* optional — without it every month is treated as measurable */
  }
  const growthRes = await run({
    dimensions: [{ name: 'yearMonth' }],
    metrics: [{ name: 'newUsers' }, { name: 'sessions' }, { name: 'keyEvents' }],
    orderBys: [{ dimension: { dimensionName: 'yearMonth' } }],
    limit: '60',
  });
  const months: GrowthMonth[] = rowsOf(growthRes).map((r: any) => {
    const ym = dv(r, 0);
    const iso = `${ym.slice(0, 4)}-${ym.slice(4, 6)}`;
    return {
      month: iso,
      newUsers: mv(r, 0),
      sessions: mv(r, 1),
      keyEvents: mv(r, 2),
      campaigns: [...(campaignsByMonth.get(ym) ?? [])],
      spend: spendByMonth.get(ym) ?? 0,
      // A month ending before the first key event existed cannot show conversions.
      measurable: !trackingFrom || iso >= trackingFrom.slice(0, 7),
    };
  });
  const growth = growthDuringSpend(months);
  const quality = qualityByMonth(months);

  // ── Meta CSV, if someone dropped one in ─────────────────────────────────
  const paidDir = resolve(getSiteDir(siteId), 'paid');
  let metaExport = { rows: [] as MetaRow[], from: '', to: '', totalSpend: 0 };
  let metaFile = '';
  if (existsSync(paidDir)) {
    const csvs = readdirSync(paidDir).filter((f) => f.toLowerCase().endsWith('.csv') && /meta|facebook/i.test(f)).sort();
    if (csvs.length > 0) {
      metaFile = resolve(paidDir, csvs[csvs.length - 1]);
      metaExport = parseMetaExport(readFileSync(metaFile, 'utf-8'));
    }
  }
  const meta = metaExport.rows;

  // Paid-social sessions per month, so an export covering the wrong window is
  // caught instead of reading as "Meta cost nothing".
  const socialRes = await run({
    dimensions: [{ name: 'yearMonth' }],
    metrics: [{ name: 'sessions' }],
    dimensionFilter: {
      filter: { fieldName: 'sessionSourceMedium', stringFilter: { matchType: 'PARTIAL_REGEXP', value: '^(fb|ig|an|facebook|instagram)' } },
    },
    orderBys: [{ dimension: { dimensionName: 'yearMonth' } }],
    limit: '60',
  });
  const paidSocialMonths = rowsOf(socialRes).map((r: any) => ({
    month: `${dv(r, 0).slice(0, 4)}-${dv(r, 0).slice(4, 6)}`,
    sessions: mv(r, 0),
  }));
  const coverage = metaFile ? metaCoverageGap(metaExport, paidSocialMonths) : null;

  const judged = campaigns.map((c) => judgeCampaign(c, baseline));

  if (asJson) {
    console.log(JSON.stringify({ site: siteId, startDate, campaigns: judged, channels, months, growth, quality, meta, spendCheck: { campaignTotal, dailyTotal } }, null, 2));
    return;
  }

  const md = render({ site: site.displayName, startDate, judged, channels, baseline, months, growth, quality, meta, metaExport, coverage, metaFile, campaignTotal, dailyTotal, trackingFrom });
  const stamp = new Date().toISOString().slice(0, 10);
  const researchDir = resolve(getSiteDir(siteId), 'research');
  mkdirSync(researchDir, { recursive: true });
  const primary = resolve(researchDir, `paid-analysis-${stamp}.md`);
  writeFileSync(primary, md);
  console.log(chalk.green(`\nReport: ${primary}`));
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    const copy = resolve(outDir, `${siteId}-paid-analysis-${stamp}.md`);
    writeFileSync(copy, md);
    console.log(chalk.green(`Copy:   ${copy}`));
  }

  console.log(chalk.bold(`\n$${campaignTotal.toFixed(2)} across ${judged.length} campaign(s) · non-paid baseline ${formatRate(baseline)}`));
  for (const c of judged) {
    const tag =
      c.verdict === 'working' ? chalk.green('working       ')
      : c.verdict === 'no-conversions' ? chalk.red('no conversions')
      : c.verdict === 'underperforming' ? chalk.yellow('underperforming')
      : chalk.dim('too early     ');
    console.log(`  ${tag} ${c.campaign.slice(0, 38).padEnd(39)} $${c.cost.toFixed(2).padStart(9)} · ${formatRate(c.convRate)} · ${c.costPerConversion ? `$${c.costPerConversion.toFixed(2)}/conv` : 'no conversions'}`);
  }
  if (!meta.length) console.log(chalk.yellow(`\nNo Meta export found. Drop an Ads Manager CSV in ${paidDir}/ to include paid social spend.`));
  console.log('');
}

function render(i: any): string {
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  const {
    site, startDate, judged, channels, baseline, months, growth, quality, meta, metaExport, coverage, metaFile, campaignTotal, dailyTotal, trackingFrom,
  } = i;
  const metaSpend = meta.reduce((s: number, m: MetaRow) => s + m.spend, 0);
  const paidChannels = channels.filter((c: any) => c.isPaid);
  const worst = [...paidChannels].sort((a: any, b: any) => a.convRate.rate - b.convRate.rate)[0];

  return `# ${site} — Paid Campaign Analysis

**Since:** ${startDate} · **Source:** GA4 + Google Ads link${metaFile ? ` + Meta export (\`${metaFile.split('/').pop()}\`)` : ''} · **Generated:** ${new Date().toISOString().slice(0, 10)} by \`npm run paid\`

---

# Key findings

1. **Total measured Google Ads spend: $${campaignTotal.toFixed(2)}** across ${judged.length} campaign(s).${metaSpend > 0 ? ` Meta adds $${metaSpend.toFixed(2)}.` : ' **Meta spend is not visible to GA4** — see caveats.'}
2. **The site's own non-paid conversion baseline is ${formatRate(baseline)}.** Every campaign below is judged against that, not an industry benchmark.
${judged.filter((c: any) => c.verdict === 'no-conversions').length > 0 ? `3. **${judged.filter((c: any) => c.verdict === 'no-conversions').length} campaign(s) produced zero conversions** on $${judged.filter((c: any) => c.verdict === 'no-conversions').reduce((s: number, c: any) => s + c.cost, 0).toFixed(2)} of spend.\n` : ''}${worst ? `4. **Worst paid channel: ${worst.channel} at ${formatRate(worst.convRate)}** against a ${formatRate(baseline)} non-paid baseline${separable(worst.convRate, baseline) ? ' — the intervals do not overlap, so the gap is real' : ''}.\n` : ''}${growth.multiple ? `5. **Months with spend averaged ${growth.withSpend.avgNewUsers.toFixed(0)} new users vs ${growth.withoutSpend.avgNewUsers.toFixed(0)} without — ${growth.multiple.toFixed(1)}x.** Association, not proof; see caveats.\n` : ''}

# Campaigns

| Campaign | Spend | Clicks | CPC | Sessions | Conversion | Cost/conv | Verdict |
|---|---|---|---|---|---|---|---|
${judged.map((c: any) => `| ${c.campaign} | $${c.cost.toFixed(2)} | ${c.clicks} | $${c.cpc.toFixed(2)} | ${c.sessions} | ${formatRate(c.convRate)} | ${c.costPerConversion ? `$${c.costPerConversion.toFixed(2)}` : '—'} | ${c.verdict} |`).join('\n')}

**Spend cross-check:** campaign-dimension total $${campaignTotal.toFixed(2)} vs daily-sum total $${dailyTotal.toFixed(2)} — ${Math.abs(campaignTotal - dailyTotal) < 1 ? 'agree ✓' : '**DISAGREE, do not trust these figures**'}.

# Channels

| Channel | Sessions | Conversion | Paid? |
|---|---|---|---|
${channels.map((c: any) => `| ${c.channel} | ${c.convRate.n} | ${formatRate(c.convRate)} | ${c.isPaid ? 'paid' : ''} |`).join('\n')}

# Growth vs spend

| Month | New users | Sessions | Key events | Spend | Campaigns |
|---|---|---|---|---|---|
${months.map((m: GrowthMonth) => `| ${m.month} | ${m.newUsers} | ${m.sessions} | ${m.measurable ? m.keyEvents : 'n/a'} | ${m.spend > 0 ? `$${m.spend.toFixed(2)}` : '—'} | ${m.campaigns.join(', ') || ''} |`).join('\n')}

${growth.unmeasurable.length ? `Months marked \`n/a\` predate the first key event (${trackingFrom}) — a zero there is missing instrumentation, not missing conversions.\n` : ''}
## Traffic quality by month

Traffic can rise while quality falls. This is the ceiling on converting-session rate per month.

| Month | Sessions | Conversion (ceiling) | Spend |
|---|---|---|---|
${quality.map((q: any) => `| ${q.month} | ${q.sessions} | ${pct(q.rate.rate)} | ${q.spend > 0 ? `$${q.spend.toFixed(2)}` : '—'} |`).join('\n')}

${meta.length ? `# Meta (from export)

Export covers **${metaExport.from || 'unknown'} → ${metaExport.to || 'unknown'}** · total spend **$${metaExport.totalSpend.toFixed(2)}**

${coverage && coverage.missing.length > 0 ? `> ⚠️ **This export does not cover when the traffic ran.** GA4 recorded paid-social sessions in ${coverage.missing.map((m: any) => `${m.month} (${m.sessions})`).join(', ')} — ${coverage.missing.reduce((t: number, m: any) => t + m.sessions, 0)} sessions outside the exported window. Re-export from Ads Manager covering **${coverage.missing[0].month}-01 onwards**; the $${metaExport.totalSpend.toFixed(2)} above is not the real Meta spend.\n` : ''}
| Campaign | Spend | Impressions | Clicks | CPC | Landing page views | "Results" | What results counts |
|---|---|---|---|---|---|---|---|
${meta.map((m: MetaRow) => `| ${m.campaign.replace(/\|/g, '/')} | $${m.spend.toFixed(2)} | ${m.impressions} | ${m.clicks} | ${m.clicks > 0 ? `$${(m.spend / m.clicks).toFixed(3)}` : '—'} | ${m.landingPageViews ?? '—'} | ${m.results} | ${m.resultType ?? 'unknown'}${isConversionResult(m.resultType) ? '' : ' *(not a conversion)*'} |`).join('\n')}

${meta.every((m: MetaRow) => !isConversionResult(m.resultType)) ? `**None of these campaigns optimised for a conversion.** Their "Results" are link clicks and profile visits — Meta delivered exactly what it was asked for. Landing page views (${meta.reduce((t: number, m: MetaRow) => t + (m.landingPageViews ?? 0), 0)}) is the number to compare against GA4 sessions, not Results.\n` : ''}
` : `# Meta\n\nNo export found. GA4 has **no native cost link for Meta**, so paid-social spend is invisible here even though the sessions are counted. Export from Ads Manager → Campaigns → Reports → Export CSV (Campaign name, Amount spent, Impressions, Link clicks, Results) and save to \`sites/<site>/paid/meta-ads-<date>.csv\`.\n`}

---

## Caveats

1. **Key events are a proxy, not revenue.** The conversion measured here is a GA4 key event on the website (for a site with a companion app, often a store-button click). What happens after it lives elsewhere (a checkout, App Store Connect, an attribution provider) and the two will not match. True CAC needs the downstream system.
2. **Growth-vs-spend is observational.** Months with spend also contained launches, PR and seasonality. It shows association; it cannot attribute.
3. **Cost is only queried against the campaign dimension or campaign × date.** GA4 re-attributes daily cost across coarser periods — a \`yearMonth\` query inflated real spend about 13x. The cross-check above exists to catch that.
4. **Conversion rates before ${trackingFrom || 'the first key event'} do not exist.** They are printed as \`n/a\`, never 0%.
5. **Rates carry Wilson intervals and sample size.** A campaign with few sessions is marked \`too-early\` rather than judged.

## Reproducing

\`\`\`bash
npm run paid                      # this report
npm run paid -- --start 2026-01-01
npm run paid -- --json
npm run engagement                # what people do once they land
\`\`\`
`;
}

main().catch((err) => {
  console.error(chalk.red(err?.stack ?? err));
  process.exit(1);
});
