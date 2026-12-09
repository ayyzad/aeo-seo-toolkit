/**
 * Markdown for `npm run singular`. Pure: everything it prints arrives in
 * `ReportInput`, so the report can be tested and previewed without any API.
 *
 * Display rules, the same everywhere in the report:
 *  - `n/a`   the source was not available for this run (never shown as 0)
 *  - `…`     a cohort period still maturing with nothing reported yet
 *  - `*`     a cohort value from a period that is still maturing (will rise)
 */

import { formatRate, type Proportion } from '../shared/seo/proportion.js';
import {
  TAP_CHECK_MIN_EVENTS,
  TAP_CHECK_TOLERANCE,
  type AttributionDates,
  type WebFunnel,
  type SingularSplit,
} from './singular-lib.js';
import {
  BOT_LIKE_MIN_SESSIONS,
  COHORT_PERIODS,
  registeredWithin7d,
  type ActivationRow,
  type BreakdownRow,
  type CohortPeriod,
  type DailyPoint,
  type Delta,
  type LandingPageRow,
  type PriorWindow,
  type RetentionCell,
  type RunManifest,
  type SessionSourceRow,
} from './singular-analytics.js';

export interface ReportInput {
  siteName: string;
  keyEvent: string;
  /** Carried into the snapshot so the ontology ingest can judge reliability (ontology/ingest/singular.ts). */
  conversionsReliableFrom?: string | null;
  skipLandingPrefixes?: string[];
  manifest: RunManifest;
  health: 'ok' | 'degraded' | 'failed';
  gaps: string[];
  funnel: WebFunnel;
  split: SingularSplit;
  gscClicks: number | null;
  activation: { website: ActivationRow[]; organic: ActivationRow[] | null };
  /** Null when no `retainedUsersId` is configured: the retention table is skipped. */
  retention: { website: RetentionCell[]; organic: RetentionCell[] | null } | null;
  /** The dates that bound the numbers (all optional in config; NO_ATTRIBUTION_LIMITS when none are set). */
  dates: AttributionDates;
  websiteInstalls: number;
  organicInstalls: number | null;
  breakdowns: { campaign: BreakdownRow[]; country: BreakdownRow[]; os: BreakdownRow[] };
  daily: DailyPoint[] | null;
  prior: { window: PriorWindow; clicks: Delta; installs: Delta } | null;
  landingPages: LandingPageRow[] | null;
  /** Sessions by SESSION source (return visits, second touches, bots). Absent in older snapshots. */
  sessionSources?: SessionSourceRow[] | null;
}

const v = (n: number | null | undefined) => (n === null || n === undefined ? 'n/a' : String(n));
const pctChange = (d: Delta) =>
  d.change === null ? '—' : `${d.change >= 0 ? '+' : ''}${(d.change * 100).toFixed(0)}%`;
const rate = (p: Proportion | null) => (p === null ? 'n/a' : formatRate(p));
const esc = (s: string) => s.replace(/\|/g, '/');

/** Caveat 4 text, from the configured events: which are once per user and which are every occurrence. */
function eventKinds(rows: ActivationRow[]): string {
  const names = (unit: 'users' | 'events') => rows.filter((r) => r.event.unit === unit).map((r) => r.event.label.toLowerCase());
  const users = names('users');
  const events = names('events');
  return [
    users.length ? `${users.join(', ')} ${users.length === 1 ? 'is' : 'are'} counted once per user (shown as a share of installs)` : '',
    events.length ? `${events.join(', ')} ${events.length === 1 ? 'is' : 'are'} counted on every occurrence (shown per install)` : '',
  ]
    .filter(Boolean)
    .join('; ') + '. Never read the two on one axis.';
}

function activationCell(row: ActivationRow, period: CohortPeriod): string {
  const c = row.cells.find((x) => x.period === period)!;
  if (c.value === null) return c.mature ? 'n/a' : '…';
  const star = c.mature ? '' : '*';
  // "n of installs", not just the rate: a value above installs (re-engagement credit) must stay visible, not print as 100%.
  if (row.event.unit === 'users') return c.rate ? `${(c.rate.rate * 100).toFixed(1)}% (${c.value}/${c.rate.n})${star}` : `${c.value}${star}`;
  return c.perInstall !== null ? `${c.perInstall.toFixed(2)}/install (${c.value})${star}` : `${c.value}${star}`;
}

function retentionCell(cells: RetentionCell[] | null, period: CohortPeriod): string {
  if (!cells) return 'n/a';
  const c = cells.find((x) => x.period === period)!;
  if (c.retained === null) return c.mature ? 'n/a' : '…';
  return `${c.rate ? `${(c.rate.rate * 100).toFixed(1)}%` : '—'} (${c.retained})${c.mature ? '' : '*'}`;
}

function breakdownTable(title: string, head: string, rows: BreakdownRow[]): string {
  if (!rows.length) return '';
  const reg = (r: BreakdownRow) => {
    const x = r.agg.cohorts.registration?.['7d'] ?? null;
    return x === null ? '—' : String(x);
  };
  return `### ${title}

| ${head} | Link clicks | Installs | Click → install | Registered (7d, raw) |
|---|---|---|---|---|
${rows.map((r) => `| ${esc(r.value)} | ${r.agg.clicks} | ${r.agg.installs} | ${r.agg.clicks ? `${((r.agg.installs / r.agg.clicks) * 100).toFixed(1)}%` : '—'} | ${reg(r)} |`).join('\n')}
`;
}

export function renderReport(i: ReportInput): string {
  const { funnel, split, gscClicks, keyEvent, gaps, manifest: m } = i;
  const t = funnel.totals;
  const w = m.window;
  const allInstalls = t.installs + split.otherInstalls;
  const google = funnel.rows.find((r) => r.channel === 'google');
  const singularOnly = t.newUsers === null ? [] : funnel.rows.filter((r) => r.inSingular && !r.inGa4);
  const investigate = funnel.rows.filter((r) => r.tapGap === 'investigate');
  const skewed = funnel.rows.filter((r) => r.tapGap === 'expected-skew');
  const tapCol = (r: (typeof funnel.rows)[number]) =>
    r.tapGap === 'expected-skew' ? `${r.tapCheck} (expected skew)` : r.tapGap === 'investigate' ? `**${r.tapCheck} — investigate**` : r.tapCheck;
  const sources = ['Singular (source *WebSite*, by `pcn`)'];
  if (t.newUsers !== null) sources.unshift(`GA4 (\`firstUserSource\`, key event \`${keyEvent}\`)`);
  if (gscClicks !== null) sources.push('Search Console');

  const regWeb = registeredWithin7d(i.activation.website);
  const regOrg = registeredWithin7d(i.activation.organic);
  const regMature = regWeb?.mature ?? false;
  /** Registered (7d) in the channel table: same legend as the cohort tables. */
  const reg = (n: number | null) => (n === null ? (regMature ? 'n/a' : '…') : `${n}${regMature ? '' : '*'}`);
  const share = (k: number, n: number) => (n > 0 ? `${((k / n) * 100).toFixed(1)}%` : 'n/a');
  const nonOrganic = split.otherSources.filter((o) => o.source !== 'Organic' && o.installs > 0);

  // New users are counted by registrations: an Organic install is mostly an existing
  // user's first launch of an SDK build (the SDK go-live date), not a new person.
  const accounts =
    regWeb && regOrg
      ? `**The website brought ${regWeb.value} of ${regWeb.value + regOrg.value} new accounts (${share(regWeb.value, regWeb.value + regOrg.value)}); Organic brought the other ${regOrg.value}** (registered within 7 days${regWeb.mature && regOrg.mature ? '' : ', still maturing'}). Count new users this way, not by installs: ${v(i.organicInstalls)} Organic installs produced ${regOrg.value} accounts, because Singular counts every existing user's first launch of an app build with its SDK${i.dates.sdkLiveFrom ? ` (live since ${i.dates.sdkLiveFrom})` : ''} and every reinstall as an install. See caveat 7.${nonOrganic.length ? ` Other install sources: ${nonOrganic.map((o) => `${o.source} ${o.installs}`).join(', ')}.` : ''}`
      : `**The website is ${share(t.installs, allInstalls)} of all tracked installs** (${t.installs} of ${allInstalls}; the rest: ${split.otherSources.map((o) => `${o.source} ${o.installs}`).join(', ') || 'none'}). Organic installs include existing users updating or reinstalling, so this is not a share of new users (caveat 7).`;

  const findings: string[] = [
    `**${v(t.newUsers)} new users → ${v(t.storeTaps)} store taps → ${t.clicks} Singular clicks → ${t.installs} installs → ${reg(t.registrations)} registered (7d).**`,
    accounts,
  ];
  if (google) {
    findings.push(
      `**Google:** ${gscClicks !== null ? `${gscClicks} search clicks (GSC) → ` : ''}${v(google.newUsers)} new users → ${v(google.storeTaps)} taps → ${google.clicks} clicks → ${google.installs} installs${google.userToInstall ? ` (${formatRate(google.userToInstall)} of new users)` : ''}.`,
    );
  }
  if (i.prior && i.prior.window.coverage !== 'none') {
    findings.push(
      `**vs the previous ${i.prior.window.start} → ${i.prior.window.end}:** clicks ${i.prior.clicks.current} (${pctChange(i.prior.clicks)}), installs ${i.prior.installs.current} (${pctChange(i.prior.installs)})${i.prior.window.coverage === 'partial' ? ' — the link existed for only part of the previous window' : ''}${i.prior.window.preServerAttribution ? ` — and the previous window includes days before ${i.dates.serverAttributionFrom}, when clicks undercount, so part of any rise is the fix, not growth` : ''}.`,
    );
  }
  if (investigate.length) {
    findings.push(
      `**Taps and clicks disagree in a direction attribution does not explain on ${investigate.length} channel(s):** ${investigate.map((r) => `${r.channel} (${r.storeTaps} taps vs ${r.clicks} clicks)`).join('; ')}. See caveat 3.`,
    );
  }
  if (skewed.length) {
    findings.push(
      `**${skewed.length} channel(s) show the expected first-touch skew** (${skewed.map((r) => r.channel).join(', ')}): the site credits the first non-direct touch, GA4 the first touch of any kind. Not an error; see caveat 3.`,
    );
  }
  for (const r of i.sessionSources ?? []) {
    if (r.flags.includes('referral-link')) {
      findings.push(
        `**${r.channel} sends people to a referral link** (${r.referralCodes.map((c) => `\`/refer/${c}\``).join(', ')}): ${r.sessions} sessions, ${r.engagedSessions} engaged. Someone is sharing their code there — check that the referred accounts are genuine before treating it as a channel.`,
      );
    }
  }
  const bots = (i.sessionSources ?? []).filter((r) => r.flags.includes('bot-like'));
  if (bots.length) {
    findings.push(
      `**Not people:** ${bots.map((r) => `${r.channel} (${r.sessions} sessions, 0 engaged)`).join('; ')}. Excluded from channel judgements in \`npm run intelligence\`.`,
    );
  }
  const topPage = i.landingPages?.find((p) => p.storeTaps > 0);
  if (topPage) findings.push(`**Top store-tap landing page:** \`${topPage.path}\` — ${topPage.storeTaps} taps from ${topPage.sessions} sessions.`);

  const banners = [
    w.clamped ? `Start clamped to ${i.dates.websiteLinkLiveFrom} (asked for ${w.requestedStart}): the website Singular link did not exist before it.` : '',
    w.start < i.dates.serverAttributionFrom
      ? `⚠️ This window starts before ${i.dates.serverAttributionFrom}, when the channel moved server-side. Before that a tap made before the page's JavaScript ran went to the store with no Singular click, so clicks and installs **undercount** for those days.`
      : '',
    m.dataAvailability && !m.dataAvailability.allAvailable
      ? `⚠️ Singular has not finished processing ${m.dataAvailability.date}${m.dataAvailability.pending.length ? ` (${m.dataAvailability.pending.join(', ')})` : ''}: the last day undercounts. Re-run tomorrow for the final number.`
      : '',
    ...gaps.map((g) => `⚠️ ${g}`),
  ].filter(Boolean);

  const organic = i.activation.organic;

  return `# ${i.siteName} — Website → Install Funnel

**Window:** ${w.start} → ${w.end} · **Sources:** ${sources.join(' + ')} · **Run health:** ${i.health} · **Generated:** ${m.generatedAt.slice(0, 16).replace('T', ' ')} UTC by \`npm run singular\`

${banners.map((b) => `> ${b}\n`).join('')}
---

# Key findings

${findings.map((f, n) => `${n + 1}. ${f}`).join('\n')}

# By channel

| Channel | New users | Store taps | Link clicks | Installs | Registered (7d) | Click → install | User → install | Taps vs clicks |
|---|---|---|---|---|---|---|---|---|
${funnel.rows.map((r) => `| ${esc(r.channel)} | ${v(r.newUsers)} | ${v(r.storeTaps)} | ${r.clicks} | ${r.installs} | ${reg(r.registrations)} | ${formatRate(r.installRate)} | ${rate(r.userToInstall)} | ${tapCol(r)} |`).join('\n')}
| **Total** | **${v(t.newUsers)}** | **${v(t.storeTaps)}** | **${t.clicks}** | **${t.installs}** | **${reg(t.registrations)}** | | | |

${i.sessionSources?.length ? `# Sessions by source

Every session by the source of THAT visit (the table above credits the first visit only). Sessions per new user above 1 means people come back, or arrive here a second time after first coming another way; \`—\` means every session from this source was a return visit or a later touch. Flags: **bot-like** = ${BOT_LIKE_MIN_SESSIONS}+ sessions, none engaged; **referral-link** = most sessions land on \`/refer/<code>\`.

| Channel | Sessions | Engaged | Engagement rate | Store taps | Sessions / new user | Top landing pages | Flag |
|---|---|---|---|---|---|---|---|
${i.sessionSources.slice(0, 25).map((r) => `| ${esc(r.channel)} | ${r.sessions} | ${r.engagedSessions} | ${formatRate(r.engagementRate)} | ${r.storeTaps} | ${r.sessionsPerNewUser === null ? '—' : r.sessionsPerNewUser.toFixed(1)} | ${r.topLandingPages.map((p) => `\`${esc(p.page)}\` ${p.sessions}`).join(', ')} | ${r.flags.join(', ')} |`).join('\n')}
${i.sessionSources.length > 25 ? `\n…and ${i.sessionSources.length - 25} more in the JSON snapshot.\n` : ''}
` : ''}${i.daily ? `**Click cross-check:** channel total ${t.clicks} vs daily-series total ${i.daily.reduce((s, d) => s + d.clicks, 0)} — ${i.daily.reduce((s, d) => s + d.clicks, 0) === t.clicks ? 'agree ✓' : '**DISAGREE: two Singular reports for the same window differ, do not trust these figures**'}.

` : ''}${singularOnly.length ? `**In Singular but not GA4:** ${singularOnly.map((r) => `\`${r.channel}\``).join(', ')}. Usually channel names written before the server-side change (a CTA location or a preview host in \`pcn\`), or a channel GA4 files under a different source.\n` : ''}
# What installs did next

Website installs: **${i.websiteInstalls}**${i.organicInstalls !== null ? ` · Organic installs: **${i.organicInstalls}**${regOrg ? `, of which ${regOrg.value} registered as new accounts` : ''}. Most Organic installs are existing users opening their first app build with the Singular SDK, so the Organic column is not a like-for-like benchmark for the website (caveat 7)` : ''}. People-events are a share of installs; activity-events are events per install (one person can scan many times). \`*\` = period still maturing, \`…\` = maturing with nothing yet.

${i.activation.website.length ? `| Step | Counts | Website 1d | Website 7d | Website 30d |${organic ? ' Organic 7d |' : ''}
|---|---|---|---|---|${organic ? '---|' : ''}
${i.activation.website.map((row) => `| ${row.event.label} | ${row.event.unit === 'users' ? 'people' : 'events'} | ${COHORT_PERIODS.map((p) => activationCell(row, p)).join(' | ')} |${organic ? ` ${activationCell(organic.find((o) => o.event.key === row.event.key)!, '7d')} |` : ''}`).join('\n')}
` : '_No cohort events configured (SiteConfig.analytics.attribution.events), so activation by step is not shown._'}

${i.retention ? `### Retention

| | Day 1 | Day 7 | Day 30 |
|---|---|---|---|
| Website | ${COHORT_PERIODS.map((p) => retentionCell(i.retention!.website, p)).join(' | ')} |
${i.retention!.organic ? `| Organic | ${COHORT_PERIODS.map((p) => retentionCell(i.retention!.organic, p)).join(' | ')} |\n` : ''}
` : ''}
# Breakdowns (website installs)

${breakdownTable('By utm_campaign', 'utm_campaign', i.breakdowns.campaign)}
${breakdownTable('By country', 'Country', i.breakdowns.country)}
${breakdownTable('By OS', 'OS', i.breakdowns.os)}
${i.daily ? `# Daily

| Date | Link clicks | Installs |
|---|---|---|
${i.daily.map((d) => `| ${d.date} | ${d.clicks} | ${d.installs} |`).join('\n')}
` : ''}
${i.prior ? `# Period over period

Previous window **${i.prior.window.start} → ${i.prior.window.end}** (${i.prior.window.coverage === 'full' ? 'link live throughout' : i.prior.window.coverage === 'partial' ? 'link live for part of it: not a like-for-like comparison' : 'link not yet live: no comparison'}).${i.prior.window.preServerAttribution && i.prior.window.coverage !== 'none' ? `

> ⚠️ The previous window includes days before ${i.dates.serverAttributionFrom}, when clicks and installs undercount. A rise against it is partly the attribution fix, not growth.` : ''}
${i.prior.window.coverage === 'none' ? '' : `
| | This window | Previous | Change |
|---|---|---|---|
| Link clicks | ${i.prior.clicks.current} | ${v(i.prior.clicks.previous)} | ${pctChange(i.prior.clicks)} |
| Installs | ${i.prior.installs.current} | ${v(i.prior.installs.previous)} | ${pctChange(i.prior.installs)} |
`}` : ''}
${i.landingPages ? `# Landing pages → store taps

Every landing page with sessions, joined to Search Console by path. Taps are events, so the rate is a ceiling on converting sessions. Singular cannot see the page, so this stops at the tap.

| Page | GSC clicks | GSC impressions | Sessions | Store taps | Tap rate |
|---|---|---|---|---|---|
${i.landingPages.slice(0, 30).map((p) => `| \`${esc(p.path)}\` | ${v(p.gscClicks)} | ${v(p.gscImpressions)} | ${p.sessions} | ${p.storeTaps} | ${formatRate(p.tapRate)} |`).join('\n')}
${i.landingPages.length > 30 ? `\n…and ${i.landingPages.length - 30} more in the JSON snapshot.\n` : ''}` : ''}
---

## Caveats

1. **Store taps are events, not people.** One visitor can tap twice. User → install uses new users as the base, which is the honest denominator.
2. **Cohorts mature.** A 7-day value is only final 8 days after the window ends; until then it is marked \`*\` and will rise. Singular writes nothing (not 0) for a value it has not computed, so an unreported maturing value is \`…\`, never 0.
3. **Taps vs clicks** counts the same gesture from both ends: GA4 in the browser, Singular at the tracked redirect. Judged only when the larger side has ${TAP_CHECK_MIN_EVENTS}+ events (\`too-few\` otherwise); a gap over ${TAP_CHECK_TOLERANCE * 100}% of the larger side is flagged (ad-ops reconcile two click counters above 10%, and a browser tag against a server count routinely sits 10-20% apart). **The two sides do not credit the same channel**: the website records the first *non-direct* touch within 30 days and ranks a paid click id above the referrer (\`fbclid\` → facebook, even from Instagram); GA4's firstUserSource is the first touch of any kind, forever, by referrer. That moves credit out of \`direct\` into other channels, so *direct: taps above clicks* and *other channels: clicks above taps* are marked **expected skew**. The opposite direction is marked **investigate**: clicks above taps on direct, or taps above clicks elsewhere, point at \`/go\` being followed without a tap (prefetch, bots), a CTA not routed through \`/go\`, or an in-app WebView dropping the redirect.
${i.activation.website.length ? `4. **Two kinds of event.** ${eventKinds(i.activation.website)}` : ''}
5. **Small numbers.** Every rate carries a Wilson interval; with a handful of installs a channel's rate is a direction, not a result.
6. **Different clocks.** Singular dates an install when it happened, the click behind it can sit in the previous window; GSC data lags 2-3 days, so its last days read low.
7. **An install is not a new person.** Singular counts a device's first launch of an app build carrying its SDK as an install${i.dates.sdkLiveFrom ? `. The SDK shipped on ${i.dates.sdkLiveFrom}, so every existing user who updated after that, and anyone who reinstalls, is an install` : ', so existing users who update or reinstall are installs too'}, almost always under Organic because no click came before it. "Registered" counts only new accounts and is the new-user number.
${i.dates.eventsTrackedFrom ? `8. **"First" means first since ${i.dates.eventsTrackedFrom}.** Once-per-user events were only recorded from then, so an established user's first qualifying event after that date still counts as their "first".` : ''}

## Run

| | |
|---|---|
| Run id | \`${m.runId}\` |
| Git | \`${m.gitSha ?? 'unknown'}\` |
| Window | ${w.start} → ${w.end} (today ${w.today}) |
| Thresholds | ${Object.entries(m.thresholds).map(([k, x]) => `${k}=${x}`).join(', ')} |
| Singular data | ${m.dataAvailability ? `${m.dataAvailability.date}: ${m.dataAvailability.allAvailable ? 'fully processed' : 'NOT fully processed'}` : 'not checked'} |
| Total | ${(m.totalMs / 1000).toFixed(1)}s |

| Source | State | Rows | Time | HTTP calls | Detail |
|---|---|---|---|---|---|
${m.sources.map((s) => `| ${s.source} | ${s.state} | ${v(s.rows)} | ${(s.ms / 1000).toFixed(1)}s | ${v(s.attempts)} | ${esc([s.detail, s.reportIds?.length ? `report ${s.reportIds.join(', ')}` : ''].filter(Boolean).join(' · '))} |`).join('\n')}

## Reproducing

\`\`\`bash
npm run singular -- --start ${w.start} --end ${w.end}
npm run singular -- --json            # the same data as one JSON document
npm run singular -- --log-json        # structured progress on stderr
\`\`\`
`;
}
