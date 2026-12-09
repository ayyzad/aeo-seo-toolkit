/**
 * Engagement Analysis — per-page UX/behaviour report from GA4.
 *
 * Answers "where is attention going, and where does it convert" for every page
 * on the site, blog and product alike. Distinct from `health`, which is a
 * search-performance report: this one ignores GSC entirely and looks at what
 * people do once they arrive.
 *
 * Writes a standalone markdown report with the findings and recommendations at
 * the TOP, then the data behind them, so it can be handed to someone who was
 * not in the room.
 *
 * Usage:
 *   npm run engagement                          # 90d, report to sites/<site>/research/
 *   npm run engagement -- --days 28
 *   npm run engagement -- --out ~/Desktop       # write the report elsewhere too
 *   npm run engagement -- --json                # machine-readable, no file
 *   npm run engagement -- --min-sessions 30     # raise the bar for "worth reading"
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { google } from 'googleapis';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { getGoogleAuth } from '../../shared/lib/google-auth.js';
import { isGa4Configured, listKeyEvents } from '../../shared/lib/ga4.js';
import { ga4PropertyId } from '../../shared/sites/analytics.js';
import { proportion, formatRate, MIN_RATE_SAMPLE } from '../../shared/seo/proportion.js';
import {
  buildFindings,
  buildRecommendations,
  siteConversion,
  type PageStat,
  type DeviceStat,
} from '../engagement-lib.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    days: { type: 'string' },
    out: { type: 'string' },
    json: { type: 'boolean', default: false },
    'min-sessions': { type: 'string' },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const days = parseInt(String(args.days ?? '90'), 10);
const asJson = Boolean(args.json);
const minSessions = parseInt(String(args['min-sessions'] ?? '5'), 10);
const outDir = args.out ? String(args.out).replace(/^~/, homedir()) : undefined;

const num = (v: string | null | undefined) => (v == null || v === '' ? 0 : Number(v) || 0);

async function main() {
  const site = getSite(siteId);
  const propertyId = ga4PropertyId(site);
  if (!isGa4Configured(propertyId)) {
    console.error(chalk.red(`${site.id}: GA4 property id not set — engagement analysis needs GA4.`));
    process.exit(1);
  }
  const auth = getGoogleAuth();
  const prop = `properties/${propertyId}`;
  const data = google.analyticsdata({ version: 'v1beta', auth });
  const dateRanges = [{ startDate: `${days}daysAgo`, endDate: 'yesterday' }];
  // A GA4 property can collect several hosts (other sites, localhost, preview
  // URLs). Without this filter, traffic from hosts that are not this site mixes
  // into its numbers.
  const hostFilter = {
    filter: {
      fieldName: 'hostName',
      stringFilter: { matchType: 'ENDS_WITH' as const, value: site.domain },
    },
  };
  const withHost = (f: any) => (f ? { andGroup: { expressions: [hostFilter, f] } } : hostFilter);

  const run = (body: any) =>
    data.properties.runReport({
      property: prop,
      requestBody: { dateRanges, ...body, dimensionFilter: withHost(body.dimensionFilter) },
    });
  const rowsOf = (r: any) => r.data.rows ?? [];
  const dv = (r: any, i: number) => r.dimensionValues?.[i]?.value ?? '';
  const mv = (r: any, i: number) => num(r.metricValues?.[i]?.value);

  if (!asJson) console.log(chalk.dim(`Pulling ${days}d of GA4 for ${site.displayName}…`));

  // ── Page-scoped: every view, anywhere in a session ────────────────────
  const pv = await run({
    dimensions: [{ name: 'pagePath' }],
    metrics: [{ name: 'screenPageViews' }, { name: 'totalUsers' }, { name: 'userEngagementDuration' }],
    orderBys: [{ metric: { metricName: 'screenPageViews' }, desc: true }],
    limit: '250',
  });
  const views = new Map<string, { views: number; users: number; engSec: number }>();
  for (const r of rowsOf(pv)) views.set(dv(r, 0), { views: mv(r, 0), users: mv(r, 1), engSec: mv(r, 2) });

  // ── Session-scoped: only sessions that STARTED on the page ────────────
  const lp = await run({
    dimensions: [{ name: 'landingPagePlusQueryString' }],
    metrics: [
      { name: 'sessions' },
      { name: 'engagementRate' },
      { name: 'bounceRate' },
      { name: 'sessionKeyEventRate' },
      { name: 'keyEvents' },
    ],
    orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
    limit: '250',
  });
  const land = new Map<string, { sessions: number; engRate: number; bounceRate: number; convRate: number; keys: number }>();
  for (const r of rowsOf(lp)) {
    const path = (dv(r, 0).split('?')[0] || '/').trim();
    if (!path || path === '(not set)') continue;
    const s = mv(r, 0);
    const cur = land.get(path) ?? { sessions: 0, engRate: 0, bounceRate: 0, convRate: 0, keys: 0 };
    // Query-string variants collapse to one path; weight the rates by sessions.
    const total = cur.sessions + s || 1;
    cur.engRate = (cur.engRate * cur.sessions + mv(r, 1) * s) / total;
    cur.bounceRate = (cur.bounceRate * cur.sessions + mv(r, 2) * s) / total;
    cur.convRate = (cur.convRate * cur.sessions + mv(r, 3) * s) / total;
    cur.sessions += s;
    cur.keys += mv(r, 4);
    land.set(path, cur);
  }

  const pages: PageStat[] = [...new Set([...views.keys(), ...land.keys()])]
    .filter((p) => p && p !== '(not set)')
    .map((path) => {
      const v = views.get(path) ?? { views: 0, users: 0, engSec: 0 };
      const l = land.get(path) ?? { sessions: 0, engRate: 0, bounceRate: 0, convRate: 0, keys: 0 };
      return {
        path,
        views: v.views,
        users: v.users,
        secPerView: v.views > 0 ? v.engSec / v.views : 0,
        sessions: l.sessions,
        engRate: l.engRate,
        bounceRate: l.bounceRate,
        convRate: l.convRate,
        keys: l.keys,
        isBlog: path.startsWith('/blog/'),
      };
    })
    .sort((a, b) => b.views - a.views);

  // ── CTA placement: outbound clicks grouped by the ct= campaign param ──
  const ctaRes = await run({
    dimensions: [{ name: 'linkUrl' }],
    metrics: [{ name: 'eventCount' }],
    dimensionFilter: {
      filter: { fieldName: 'eventName', stringFilter: { matchType: 'EXACT', value: 'click' } },
    },
    orderBys: [{ metric: { metricName: 'eventCount' }, desc: true }],
    limit: '60',
  });
  const cta = new Map<string, number>();
  const outbound: Array<{ url: string; clicks: number }> = [];
  for (const r of rowsOf(ctaRes)) {
    const url = dv(r, 0);
    const clicks = mv(r, 0);
    outbound.push({ url, clicks });
    const m = url.match(/[?&]ct=([^&]+)/);
    if (m) cta.set(m[1], (cta.get(m[1]) ?? 0) + clicks);
  }

  // ── Events, device, scroll depth ──────────────────────────────────────
  const evRes = await run({
    dimensions: [{ name: 'eventName' }],
    metrics: [{ name: 'eventCount' }, { name: 'sessions' }, { name: 'totalUsers' }],
    orderBys: [{ metric: { metricName: 'eventCount' }, desc: true }],
    limit: '40',
  });
  const events = rowsOf(evRes).map((r: any) => ({
    name: dv(r, 0),
    count: mv(r, 0),
    sessions: mv(r, 1),
    users: mv(r, 2),
  }));

  const devRes = await run({
    dimensions: [{ name: 'deviceCategory' }],
    metrics: [{ name: 'sessions' }, { name: 'engagementRate' }, { name: 'sessionKeyEventRate' }, { name: 'averageSessionDuration' }],
    orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
  });
  const devices: DeviceStat[] = rowsOf(devRes).map((r: any) => ({
    device: dv(r, 0),
    sessions: mv(r, 0),
    engRate: mv(r, 1),
    convRate: mv(r, 2),
    avgSessionSec: mv(r, 3),
  }));

  const scrollRes = await run({
    dimensions: [{ name: 'pagePath' }],
    metrics: [{ name: 'eventCount' }],
    dimensionFilter: { filter: { fieldName: 'eventName', stringFilter: { matchType: 'EXACT', value: 'scroll' } } },
    orderBys: [{ metric: { metricName: 'eventCount' }, desc: true }],
    limit: '25',
  });
  const scrollByPath = new Map<string, number>();
  for (const r of rowsOf(scrollRes)) scrollByPath.set(dv(r, 0), mv(r, 0));

  let keyEventNames: string[] = [];
  try {
    keyEventNames = (await listKeyEvents(propertyId)).map((k) => `${k.eventName}${k.createdAt ? ` (since ${k.createdAt})` : ''}`);
  } catch {
    /* config read is optional */
  }

  const findings = buildFindings({ pages, devices, scrollByPath });
  const recommendations = buildRecommendations(findings, pages);

  if (asJson) {
    console.log(JSON.stringify({ site: siteId, days, pages, devices, events, cta: [...cta], scroll: [...scrollByPath], findings, recommendations }, null, 2));
    return;
  }

  const md = renderReport({ site: site.displayName, siteId, days, pages, devices, events, cta, outbound, scrollByPath, findings, recommendations, keyEventNames });

  const stamp = new Date().toISOString().slice(0, 10);
  const researchDir = resolve(getSiteDir(siteId), 'research');
  mkdirSync(researchDir, { recursive: true });
  const primary = resolve(researchDir, `engagement-analysis-${stamp}.md`);
  writeFileSync(primary, md);
  console.log(chalk.green(`\nReport: ${primary}`));
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    const copy = resolve(outDir, `${siteId}-engagement-analysis-${stamp}.md`);
    writeFileSync(copy, md);
    console.log(chalk.green(`Copy:   ${copy}`));
  }

  console.log(chalk.bold(`\n${findings.length} finding(s):`));
  for (const f of findings) console.log(`  ${f.confidence === 'high' ? chalk.green('high  ') : f.confidence === 'medium' ? chalk.yellow('medium') : chalk.dim('low   ')} ${f.headline}`);
  console.log('');
}

function renderReport(i: {
  site: string;
  siteId: string;
  days: number;
  pages: PageStat[];
  devices: DeviceStat[];
  events: Array<{ name: string; count: number; sessions: number; users: number }>;
  cta: Map<string, number>;
  outbound: Array<{ url: string; clicks: number }>;
  scrollByPath: Map<string, number>;
  findings: ReturnType<typeof buildFindings>;
  recommendations: ReturnType<typeof buildRecommendations>;
  keyEventNames: string[];
}): string {
  const pct = (n: number) => `${(n * 100).toFixed(0)}%`;
  const blog = i.pages.filter((p) => p.isBlog);
  const nonBlog = i.pages.filter((p) => !p.isBlog);
  const sum = (rows: PageStat[], k: 'views' | 'sessions' | 'keys') => rows.reduce((s, p) => s + p[k], 0);
  const site = siteConversion(i.pages);

  const pageRows = (rows: PageStat[]) =>
    rows
      .map(
        (p) =>
          `| ${p.path} | ${p.views} | ${p.users} | ${p.secPerView.toFixed(0)} | ${p.sessions} | ${pct(p.engRate)} | ${pct(p.bounceRate)} | ${pct(p.convRate)} | ${p.keys} |`,
      )
      .join('\n');

  const confLabel = { high: 'High', medium: 'Medium', low: 'Low' } as const;

  return `# ${i.site} — Site Engagement Analysis

**Window:** last ${i.days} days · **Source:** GA4 (page + session scoped) · **Generated:** ${new Date().toISOString().slice(0, 10)} by \`npm run engagement\`

---

# Key findings

${i.findings.length === 0 ? '_No pattern crossed the reporting thresholds this period._' : i.findings.map((f, n) => `${n + 1}. **${f.headline}**\n   ${f.evidence}\n   _Confidence: ${confLabel[f.confidence]} (n=${f.n})_`).join('\n\n')}

# Recommendations

${
  i.recommendations.length === 0
    ? '_No recommendation follows from this period\'s findings._'
    : `Ranked by confidence. Every row traces to a finding above — judgment about whether to act is still yours.

| # | Do this | Why | Confidence |
|---|---|---|---|
${i.recommendations.map((r, n) => `| ${n + 1} | **${r.action}** | ${r.why} | ${confLabel[r.confidence]} (n=${r.n}) |`).join('\n')}`
}

---

## How to read this

Two scopes appear below, and mixing them up leads to wrong conclusions:

| Column | Scope | Means |
|---|---|---|
| \`views\`, \`users\`, \`sec/view\` | **Page-scoped** | Every view of the page, anywhere in a session |
| \`entries\`, \`eng%\`, \`bounce%\`, \`conv%\`, \`keys\` | **Session-scoped** | Only sessions that *started* on this page |

- \`sec/view\` = \`userEngagementDuration ÷ screenPageViews\` — engaged seconds per view, not wall-clock.
- \`eng%\` = GA4 engagement rate (>10s, converted, or 2+ pageviews).
- \`conv%\` = \`sessionKeyEventRate\` — share of sessions firing at least one key event.
- \`keys\` = raw key-event count; one session can fire several.

**Key events on this property:** ${i.keyEventNames.length ? i.keyEventNames.join(', ') : 'unavailable'}

> ⚠️ **Sample size.** A rate off a handful of sessions is not a measurement. Rows under ${MIN_RATE_SAMPLE} sessions are directional only — the report marks confidence accordingly, and \`n\` is always shown.

---

## 1. The split

| | Views | Entry sessions | Key events | Pages with traffic |
|---|---|---|---|---|
| Non-blog | ${sum(nonBlog, 'views')} | ${sum(nonBlog, 'sessions')} | ${sum(nonBlog, 'keys')} | ${nonBlog.length} |
| Blog | ${sum(blog, 'views')} | ${sum(blog, 'sessions')} | ${sum(blog, 'keys')} | ${blog.length} |

Site-wide conversion: **${formatRate(site)}**

## 2. Non-blog pages

| Page | Views | Users | sec/view | Entries | Eng% | Bounce% | Conv% | Keys |
|---|---|---|---|---|---|---|---|---|
${pageRows(nonBlog.slice(0, 30))}

## 3. Blog posts

| Page | Views | Users | sec/view | Entries | Eng% | Bounce% | Conv% | Keys |
|---|---|---|---|---|---|---|---|---|
${pageRows(blog.slice(0, 60))}

## 4. CTA placement

Outbound clicks grouped by the \`ct=\` campaign parameter — which buttons people actually press.

| Placement | Clicks |
|---|---|
${[...i.cta.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `| \`${k}\` | ${v} |`).join('\n') || '| _no ct= parameters found_ | |'}

Top outbound destinations:

| Destination | Clicks |
|---|---|
${i.outbound.slice(0, 12).map((o) => `| ${o.url.slice(0, 90)} | ${o.clicks} |`).join('\n')}

## 5. Events

| Event | Count | Sessions | Users |
|---|---|---|---|
${i.events.map((e) => `| ${e.name} | ${e.count} | ${e.sessions} | ${e.users} |`).join('\n')}

## 6. Device

| Device | Sessions | Engaged | Converted | Avg session |
|---|---|---|---|---|
${i.devices.map((d) => `| ${d.device} | ${d.sessions} | ${pct(d.engRate)} | ${pct(d.convRate)} | ${d.avgSessionSec.toFixed(0)}s |`).join('\n')}

## 7. Deep scroll (90% of page)

| Page | Deep scrolls | Of entry sessions |
|---|---|---|
${[...i.scrollByPath.entries()]
  .sort((a, b) => b[1] - a[1])
  .slice(0, 12)
  .map(([path, n]) => {
    const p = i.pages.find((x) => x.path === path);
    const rate = p && p.sessions > 0 ? pct(n / p.sessions) : '—';
    return `| ${path} | ${n} | ${rate} |`;
  })
  .join('\n')}

---

## Caveats

1. **Sample size** — see the warning above. Confidence labels use ${MIN_RATE_SAMPLE}+ sessions as the bar for a readable rate, 100+ for a firm one.
2. **Engagement rate is GA4's definition**, not attention. Compare pages against each other, not against an external benchmark.
3. **Newly created key events have no history** — a conversion rate cannot exist for a period before its key event was configured. Check the key-event list above against this window.
4. **Recently published pages** will show thin, unrepresentative numbers.

## Reproducing

\`\`\`bash
npm run engagement                  # this report
npm run engagement -- --days 28     # tighter window
npm run engagement -- --json        # machine-readable
npm run health                      # the search-performance counterpart
\`\`\`
`;
}

main().catch((err) => {
  console.error(chalk.red(err?.stack ?? err));
  process.exit(1);
});
