#!/usr/bin/env tsx
/**
 * Site Health Report — Macro-level GSC trends and optimization status
 *
 * No AI calls, no scraping — GSC (+ optional GA4 organic post-click) and local logs.
 * Includes query-shape split: keyword vs question vs long natural language.
 * When GA4_PROPERTY_ID is set, joins organic landing metrics to GSC by blog slug.
 *
 * Usage:
 *   npm run health                    # full report
 *   npm run health -- --weeks 8       # lookback window (default 4)
 *   npm run health -- --lag 3         # end all windows at today−3 instead of today−2 (GSC lag)
 *   npm run health -- --skip-ga       # GSC only even if GA4 is configured
 *   npm run health -- --skip-snapshot # do not write sites/{site}/seo-snapshots/
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getSite } from '../../shared/sites/registry.js';
import { ga4PropertyId, requireGscSiteUrl } from '../../shared/sites/analytics.js';
import { querySearchAnalytics, getPagePerformance, getDailyPageMetrics, getPageTotals, getSegmentTotals } from '../../shared/lib/gsc.js';
import { buildCtrCurve, expectedCtr, belowCurve, MIN_BUCKET_IMPRESSIONS } from '../../shared/seo/ctr-curve.js';
import { proportion, separable, formatRate, sessionsNeeded, MIN_RATE_SAMPLE } from '../../shared/seo/proportion.js';
import { DEFAULT_OPPORTUNITY_RULES } from '../../shared/seo/opportunities.js';
import { classifyQueryIntent, type QueryIntent } from '../../shared/keyword-intel/intent.js';
import { siteIntentBrands } from '../../shared/keyword-intel/site-brands.js';
import { listQueue, listDone, listQueueIds } from '../../shared/lib/queue.js';
import { fmtDate, lookbackWindow, adjacentWindows, gscDataEnd, shiftDays, GSC_LAG_DAYS } from '../dates.js';
import {
  buildQueryShapeReport,
  classifyQueryShape,
  QUERY_SHAPE_LABELS,
  QUERY_SHAPE_ORDER,
  type QueryShape,
} from '../query-shape.js';
import {
  isGa4Configured,
  getOrganicLandingPages,
  getOrganicTotals,
  getAiAssistantLandings,
  getKeyEventBreakdown,
  getLandingConversions,
  listKeyEvents,
  getBlogEngagementEvents,
  getAiAssistantMonthly,
} from '../../shared/lib/ga4.js';
import { joinGscAndGa4, type OrganicFlag } from '../organic-join.js';
import { pullConversionJoin } from '../../shared/seo/conversions.js';
import type { ConversionJoinInput } from '../../shared/seo/snapshot.js';
import {
  buildSeoSnapshot,
  writeSeoSnapshot,
  queryShapeForSnapshot,
  type Ga4LandingInput,
  type SeoSnapshot,
  summarizeWeeks,
  type WeekSummary,
} from '../../shared/seo/index.js';
import { loadClusters } from '../../shared/lib/cluster-registry.js';
import { findLastFullSnapshot } from '../aeo/report.js';
import { loadBenchmarks } from '../aeo/benchmarks.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    weeks: { type: 'string', default: '4' },
    lag: { type: 'string', default: String(GSC_LAG_DAYS) },
    'skip-ga': { type: 'boolean', default: false },
    'skip-snapshot': { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const weeks = parseInt(String(args.weeks ?? '4'), 10);
const lag = Math.max(parseInt(String(args.lag ?? GSC_LAG_DAYS), 10), 0);
const skipGa = (args['skip-ga'] ?? false) as boolean;
const skipSnapshot = (args['skip-snapshot'] ?? false) as boolean;

const arrow = (delta: number, inverse = false) => {
  const improved = inverse ? delta > 0 : delta < 0;
  const declined = inverse ? delta < 0 : delta > 0;
  if (improved) return chalk.green('▲');
  if (declined) return chalk.red('▼');
  return chalk.yellow('→');
};

async function main() {
  const site = getSite(siteId);
  const gscSiteUrl = requireGscSiteUrl(site);
  const propertyId = ga4PropertyId(site);

  // Every window ends at the last complete GSC day; --lag pushes it back further.
  const dataEnd = gscDataEnd(lag);
  const { startDate, endDate } = lookbackWindow(weeks * 7, dataEnd);

  const ENGAGEMENT_EVENTS = site.analytics.engagementEvents;
  const STORE_COUNTRIES = new Set(site.analytics.storeCountries);
  const inStoreLabel = 'market';
  const outStoreLabel = 'other';
  const storefrontCaption = 'the rest is outside the markets you sell in.';

  console.log(chalk.bold(`\n=== Site Health Report — ${site.displayName} ===`));
  console.log(chalk.dim(`Period: ${fmtDate(startDate)} to ${fmtDate(endDate)} (${weeks} weeks · data through today−${lag})\n`));

  // ── 1. Weekly trends ──────────────────────────────────────────────────

  console.log(chalk.cyan.bold('1. Weekly Trends\n'));

  const dailyRows = await querySearchAnalytics({
    siteUrl: gscSiteUrl,
    startDate: fmtDate(startDate),
    endDate: fmtDate(endDate),
    dimensions: ['date'],
    rowLimit: 500,
  });

  // Group by week. Partial buckets (window start, GSC lag) are labelled and
  // excluded from trend arrows so the trailing week never reads as a fake drop.
  const weeksSummary = summarizeWeeks(
    dailyRows.map((r) => ({ date: r.keys[0], impressions: r.impressions, clicks: r.clicks, position: r.position })),
    { lagDays: 0, asOf: fmtDate(endDate) },
  );

  console.log(`  ${'Week'.padEnd(14)} ${'Imp'.padStart(7)} ${'Clicks'.padStart(7)} ${'CTR'.padStart(7)} ${'Pos'.padStart(7)}`);
  console.log(chalk.dim(`  ${'─'.repeat(46)}`));

  let prevComplete: WeekSummary | null = null;
  for (const w of weeksSummary) {
    let trend = '';
    if (w.partial) {
      const why = w.partialReason === 'window-start' ? 'window start' : w.partialReason === 'lag' ? 'lag-trimmed' : 'in progress';
      trend = chalk.dim(`  (${w.days}d, ${why})`);
    } else if (prevComplete) {
      trend = ` ${arrow(w.impressions - prevComplete.impressions, true)} imp  ${arrow(w.clicks - prevComplete.clicks, true)} clicks`;
    }
    const row = `  ${w.weekStart.padEnd(14)} ${String(w.impressions).padStart(7)} ${String(w.clicks).padStart(7)} ${(w.ctr * 100).toFixed(1).padStart(6)}% ${w.position.toFixed(1).padStart(7)}`;
    console.log((w.partial ? chalk.dim(row) : row) + trend);
    if (!w.partial) prevComplete = w;
  }
  if (weeksSummary.some((w) => w.partial)) {
    console.log(
      chalk.dim(
        `  Partial weeks dimmed; arrows compare complete weeks only. Data ends ${fmtDate(endDate)} (GSC lag ${lag}d; --lag 3 on slow days).`,
      ),
    );
  }

  // Totals
  const totalImpressions = weeksSummary.reduce((sum, w) => sum + w.impressions, 0);
  const totalClicks = weeksSummary.reduce((sum, w) => sum + w.clicks, 0);
  const totalCtr = totalImpressions > 0 ? (totalClicks / totalImpressions * 100) : 0;
  console.log(chalk.dim(`  ${'─'.repeat(46)}`));
  console.log(chalk.bold(`  ${'Total'.padEnd(14)} ${String(totalImpressions).padStart(7)} ${String(totalClicks).padStart(7)} ${totalCtr.toFixed(1).padStart(6)}%`));

  // ── 2. Top pages by clicks ────────────────────────────────────────────

  console.log(chalk.cyan.bold('\n2. Top Pages by Clicks\n'));

  const pages = await getPagePerformance(gscSiteUrl, fmtDate(startDate), fmtDate(endDate), 1);
  const topByClicks = [...pages].sort((a, b) => b.clicks - a.clicks).slice(0, 10);

  for (const page of topByClicks) {
    const ctr = (page.ctr * 100).toFixed(1);
    const clickColor = page.clicks > 0 ? chalk.green : chalk.dim;
    console.log(`  ${clickColor(String(page.clicks).padStart(3))} clicks  ${String(page.impressions).padStart(5)} imp  ${ctr.padStart(5)}% CTR  pos ${page.position.toFixed(1).padStart(5)}  ${chalk.dim(page.slug)}`);
  }

  // ── 2a. Pages outside /blog/ — 16% of impressions no blog-only view reports ──

  const siteTotals = await getPageTotals(gscSiteUrl, fmtDate(startDate), fmtDate(endDate), {
    blogOnly: false,
    minImpressions: 20,
  });
  const nonBlog = siteTotals.filter((p) => !p.path.startsWith('/blog/'));
  if (nonBlog.length > 0) {
    const siteImp = siteTotals.reduce((sum, p) => sum + p.impressions, 0);
    const nonBlogImp = nonBlog.reduce((sum, p) => sum + p.impressions, 0);
    console.log(chalk.cyan.bold('\n2a. Pages outside /blog/ (same window)\n'));
    for (const p of nonBlog.slice(0, 8)) {
      const clickColor = p.clicks > 0 ? chalk.green : chalk.dim;
      console.log(`  ${clickColor(String(p.clicks).padStart(3))} clicks  ${String(p.impressions).padStart(5)} imp  ${(p.ctr * 100).toFixed(1).padStart(5)}% CTR  pos ${p.position.toFixed(1).padStart(5)}  ${chalk.dim(p.path)}`);
    }
    console.log(chalk.dim(`  ${siteImp > 0 ? ((nonBlogImp / siteImp) * 100).toFixed(0) : 0}% of site impressions are outside /blog/ — invisible to every blog-only command.`));
  }

  // ── 2b. CTR vs our own rank curve — ctr-waste relative to position, not a fixed 1% ──

  const queryPageRows = await querySearchAnalytics({
    siteUrl: gscSiteUrl,
    startDate: fmtDate(startDate),
    endDate: fmtDate(endDate),
    dimensions: ['query', 'page'],
    rowLimit: 5000,
  });
  const ctrCurve = buildCtrCurve(queryPageRows.map((r) => ({ position: r.position, impressions: r.impressions, clicks: r.clicks })));
  const curveFn = (position: number) => expectedCtr(ctrCurve, position);

  console.log(chalk.cyan.bold('\n2b. CTR vs Our Own Rank Curve\n'));
  const curveLine = ctrCurve.buckets
    .filter((b) => b.impressions > 0)
    .map((b) => `pos ${b.label}: ${(b.ctr * 100).toFixed(1)}%${b.impressions < MIN_BUCKET_IMPRESSIONS ? '*' : ''}`)
    .join(' · ');
  console.log(chalk.dim(`  Site curve (${ctrCurve.totalImpressions} query×page impressions): ${curveLine || 'no data'}  (* thin bucket)`));
  const below = belowCurve(pages, ctrCurve, { ratio: 0.5, minImpressions: 100 });
  if (below.length === 0) {
    console.log(chalk.green('  No page with ≥100 impressions earns < 50% of the CTR its position normally gets.'));
  } else {
    console.log(chalk.dim('  Pages earning < 50% of what pages at the same position get — "clicks lost" is the prize for fixing the snippet:\n'));
    for (const b of below.slice(0, 8)) {
      console.log(
        `  ${chalk.red(String(b.lostClicks).padStart(4))} clicks lost  ${String(b.page.impressions).padStart(5)} imp  ${(b.page.ctr * 100).toFixed(1).padStart(5)}% vs ${(b.expected * 100).toFixed(1).padStart(5)}% expected  pos ${b.page.position.toFixed(1).padStart(5)}  ${chalk.dim(b.page.slug)}`,
      );
    }
  }

  // ── 2c. Segments — device and country (store availability) ────────────

  console.log(chalk.cyan.bold('\n2c. Segments (device · country)\n'));
  try {
    const [byDevice, byCountry] = await Promise.all([
      getSegmentTotals(gscSiteUrl, fmtDate(startDate), fmtDate(endDate), 'device'),
      getSegmentTotals(gscSiteUrl, fmtDate(startDate), fmtDate(endDate), 'country'),
    ]);
    const devImp = byDevice.reduce((sum, d) => sum + d.impressions, 0);
    for (const d of byDevice) {
      console.log(
        `  ${d.segment.padEnd(8)} ${String(d.impressions).padStart(6)} imp ${(devImp > 0 ? (d.impressions / devImp) * 100 : 0).toFixed(0).padStart(4)}%  ${String(d.clicks).padStart(4)} clk  ${(d.ctr * 100).toFixed(1).padStart(5)}% CTR  pos ${d.position.toFixed(1).padStart(5)}`,
      );
    }
    const cImp = byCountry.reduce((sum, c) => sum + c.impressions, 0);
    const cClk = byCountry.reduce((sum, c) => sum + c.clicks, 0);
    const storeRows = byCountry.filter((c) => STORE_COUNTRIES.has(c.segment));
    const storeImp = storeRows.reduce((sum, c) => sum + c.impressions, 0);
    const storeClk = storeRows.reduce((sum, c) => sum + c.clicks, 0);
    console.log('');
    for (const c of byCountry.slice(0, 8)) {
      const inStore = STORE_COUNTRIES.has(c.segment);
      const tag = (inStore ? chalk.green : chalk.dim)((inStore ? inStoreLabel : outStoreLabel).padEnd(7));
      console.log(
        `  ${c.segment.toUpperCase().padEnd(5)} ${tag} ${String(c.impressions).padStart(6)} imp ${(cImp > 0 ? (c.impressions / cImp) * 100 : 0).toFixed(0).padStart(4)}%  ${String(c.clicks).padStart(4)} clk  ${(c.ctr * 100).toFixed(1).padStart(5)}% CTR  pos ${c.position.toFixed(1).padStart(5)}`,
      );
    }
    console.log(
      chalk.dim(
        `  ${(cImp > 0 ? (storeImp / cImp) * 100 : 0).toFixed(0)}% of impressions and ${(cClk > 0 ? (storeClk / cClk) * 100 : 0).toFixed(0)}% of clicks come from storefront countries (${[...STORE_COUNTRIES].join(', ').toUpperCase()}); ${storefrontCaption}`,
      ),
    );
  } catch (err: any) {
    console.log(chalk.yellow(`  Segment fetch failed: ${err.message?.slice(0, 100) || err}`));
  }

  // ── 2b. GSC × GA4 organic post-click (domain: PageObservation) ────────

  const gaEnabled = !skipGa && isGa4Configured(propertyId);
  /** Earliest key-event creation date — periods before it cannot show conversions. */
  let keyEventsLiveFrom: string | undefined;
  let gaLandings: Ga4LandingInput[] = [];
  let organicTotals: SeoSnapshot['organicTotals'] | undefined;
  /** GA4 primary key event per landing page, all channels: what the conversion rules read with no vendor connected. */
  let conversionJoin: ConversionJoinInput | undefined;

  if (gaEnabled) {
    console.log(chalk.cyan.bold('\n3. Organic Post-Click (GA4 × GSC)\n'));
    try {
      const [landings, gaTotals] = await Promise.all([
        getOrganicLandingPages(fmtDate(startDate), fmtDate(endDate), {
          limit: 100,
          blogOnly: true,
          propertyId,
        }),
        getOrganicTotals(fmtDate(startDate), fmtDate(endDate), propertyId),
      ]);
      gaLandings = landings;
      organicTotals = gaTotals;

      conversionJoin = await pullConversionJoin(fmtDate(startDate), fmtDate(endDate), site.analytics.primaryKeyEvent, {
        landingConversions: (a, b, event) => getLandingConversions(a, b, event, { propertyId }),
        eventCreatedAt: async (event) => (await listKeyEvents(propertyId)).find((k) => k.eventName === event)?.createdAt || null,
      });
      if (!conversionJoin.reliable) {
        console.log(chalk.dim(`  Conversions (${site.analytics.primaryKeyEvent || 'none'}): not trusted, the conversion rules fall back to key events: ${conversionJoin.reason}`));
      }

      console.log(
        chalk.dim(
          `  Organic Search (sitewide): ${gaTotals.sessions} sessions · ${(gaTotals.engagementRate * 100).toFixed(0)}% engaged · ${gaTotals.keyEvents} key events\n`,
        ),
      );

      const joined = joinGscAndGa4(
        pages.map((p) => ({
          slug: p.slug,
          page: p.page,
          impressions: p.impressions,
          clicks: p.clicks,
          ctr: p.ctr,
          position: p.position,
        })),
        landings,
        {
          siteId,
          domain: site.domain,
          startDate: fmtDate(startDate),
          endDate: fmtDate(endDate),
          expectedCtr: curveFn,
        },
      );

      const actionable = joined.filter((j) =>
        j.flags.some((f) => f === 'ctr-waste' || f === 'snippet-gap' || f === 'content-gap' || f === 'scale'),
      );

      const flagColor = (f: OrganicFlag): string => {
        const colors: Record<OrganicFlag, (s: string) => string> = {
          'ctr-waste': chalk.red,
          'snippet-gap': chalk.yellow,
          'content-gap': chalk.magenta,
          scale: chalk.green,
          thin: chalk.dim,
        };
        return colors[f](f);
      };

      const show = (actionable.length > 0 ? actionable : joined).slice(0, 15);

      if (show.length === 0) {
        console.log(chalk.dim('  No blog organic landings to join for this period'));
      } else {
        console.log(
          chalk.dim(
            '  Flags: ctr-waste = high imp / low SERP CTR · snippet-gap = fix title/meta (page engages) · content-gap = weak on-page · scale = double down\n',
          ),
        );
        console.log(
          `  ${'Imp'.padStart(5)} ${'Clk'.padStart(4)} ${'CTR'.padStart(6)} ${'Pos'.padStart(5)} ${'Sess'.padStart(5)} ${'Eng%'.padStart(5)} ${'Keys'.padStart(4)}  Flags  Slug`,
        );
        console.log(chalk.dim(`  ${'─'.repeat(72)}`));

        for (const j of show) {
          const eng = j.ga ? `${(j.ga.engagementRate * 100).toFixed(0)}%` : '—';
          const sess = j.ga ? String(j.ga.sessions) : '—';
          const keys = j.ga ? String(j.ga.keyEvents) : '—';
          const flagStr = j.flags.map(flagColor).join(', ');
          console.log(
            `  ${String(j.gsc.impressions).padStart(5)} ${String(j.gsc.clicks).padStart(4)} ${(j.gsc.ctr * 100).toFixed(1).padStart(5)}% ${j.gsc.position > 0 ? j.gsc.position.toFixed(1).padStart(5) : '—'.padStart(5)} ${sess.padStart(5)} ${eng.padStart(5)} ${keys.padStart(4)}  ${flagStr}  ${chalk.dim(j.slug)}`,
          );
        }
      }

      // ── 3b. Conversion yield (key event = your primary conversion event) ──

      // Yield = sessions that fired a key event ÷ sessions (GA4 sessionKeyEventRate).
      // Raw key-event counts overshoot because one session can tap the button several times.
      const siteYield = gaTotals.keyEventRate;
      const withYield = landings
        .filter((l) => l.slug && l.sessions >= 20)
        .map((l) => ({ ...l, yield: l.keyEventRate }));
      const yieldLabel = site.analytics.primaryKeyEvent || 'key event';
      console.log(chalk.cyan.bold(`\n3b. Conversion Yield (${yieldLabel} sessions ÷ organic sessions)\n`));
      console.log(
        chalk.dim(
          `  Sitewide organic: ${(siteYield * 100).toFixed(1)}% of ${gaTotals.sessions} sessions fired a key event (${gaTotals.keyEvents} events)  (blog pages with ≥20 sessions)\n`,
        ),
      );

      // What "key event" actually means on this property, all channels. A key
      // event configured but never firing reads as "no conversions" everywhere
      // else — here it is named.
      try {
        const keyEvents = await getKeyEventBreakdown(fmtDate(startDate), fmtDate(endDate), propertyId);
        // The earliest key event that ACTUALLY FIRES. Taking the earliest of all
        // of them picked `purchase` (configured Oct 2025, never once fired) and
        // made every pre-tracking month look like a real 0% conversion rate.
        keyEventsLiveFrom = keyEvents
          .filter((k) => k.createdAt && k.eventCount > 0)
          .map((k) => k.createdAt)
          .sort()[0];
        if (keyEvents.length > 0) {
          console.log(chalk.dim('  Key events configured in GA4 (all channels, same window):'));
          const windowEnd = fmtDate(endDate);
          // An event configured after the window closed cannot have data in it —
          // calling that "never fires" would send someone debugging a live event.
          const isNew = (k: { createdAt: string }) => !!k.createdAt && k.createdAt > windowEnd;
          for (const k of keyEvents) {
            const fresh = isNew(k);
            const dead = k.eventCount === 0 && !fresh;
            const label = dead ? chalk.yellow(k.eventName.padEnd(30)) : k.eventName.padEnd(30);
            const ai = k.aiEventCount > 0 ? chalk.magenta(`  ${k.aiEventCount} from AI assistants`) : '';
            const note = fresh
              ? chalk.cyan(`  ← new (configured ${k.createdAt}, after this window)`)
              : dead
                ? chalk.yellow('  ← configured but never fires in this window')
                : '';
            console.log(
              `    ${label} ${String(k.eventCount).padStart(5)} events ${String(k.sessions).padStart(5)} sessions${ai}${note}`,
            );
          }
          const dead = keyEvents.filter((k) => k.eventCount === 0 && !isNew(k)).map((k) => k.eventName);
          if (dead.length > 0) {
            console.log(
              chalk.dim(
                `    ${dead.length} dead key event(s) (${dead.join(', ')}) — wire them or retire them in GA4 Admin; they make "key events" mean less than it should.`,
              ),
            );
          }
          console.log('');
        }
      } catch (err: any) {
        console.log(chalk.dim(`  (key-event breakdown unavailable: ${err.message?.slice(0, 80) || err})\n`));
      }
      const byKeys = [...withYield].sort((a, b) => b.keyEvents - a.keyEvents || b.yield - a.yield).slice(0, 6);
      if (byKeys.length === 0) console.log(chalk.dim('  No blog page reached 20 organic sessions in this window.'));
      for (const l of byKeys) {
        const c = l.yield >= siteYield * 1.5 && l.keyEvents > 0 ? chalk.green : l.yield < siteYield * 0.5 ? chalk.red : chalk.white;
        // Page-level yields come from a handful of sessions; say so rather than
        // letting "55.0%" read like a measured rate off 20 sessions.
        const thin = l.sessions < MIN_RATE_SAMPLE ? chalk.dim(`  (n=${l.sessions}, indicative)`) : '';
        console.log(
          `  ${c(String(l.keyEvents).padStart(4))} keys  ${String(l.sessions).padStart(5)} sess  ${c(((l.yield * 100).toFixed(1) + '%').padStart(6))}  ${chalk.dim(l.slug)}${thin}`,
        );
      }
      const noYield = withYield.filter((l) => l.sessions >= 50 && l.keyEvents === 0);
      if (noYield.length > 0) {
        console.log(chalk.yellow('\n  Traffic that never converts (≥50 sessions, 0 key events):'));
        for (const l of noYield.slice(0, 6)) {
          console.log(`    ${String(l.sessions).padStart(5)} sess  ${(l.engagementRate * 100).toFixed(0).padStart(3)}% eng  ${chalk.dim(l.slug)}`);
        }
        console.log(chalk.dim('    Readers, not buyers — check CTA placement and whether that query intent is ours to convert.'));
      }

      // ── 3c. AI assistant referrals — the post-click side of AEO ──────────

      try {
        const ai = await getAiAssistantLandings(fmtDate(startDate), fmtDate(endDate), { propertyId });
        console.log(chalk.cyan.bold('\n3c. AI Assistant Referrals (ChatGPT · Perplexity · Gemini · Copilot …)\n'));
        if (ai.length === 0) {
          console.log(chalk.dim('  None in this window — engines mention us (see AEO) but nobody clicked through yet.'));
        } else {
          const bySource = new Map<string, { sessions: number; engaged: number; keys: number; converting: number }>();
          for (const a of ai) {
            const cur = bySource.get(a.source) ?? { sessions: 0, engaged: 0, keys: 0, converting: 0 };
            cur.sessions += a.sessions;
            cur.engaged += a.engagedSessions;
            cur.keys += a.keyEvents;
            cur.converting += a.keyEventRate * a.sessions;
            bySource.set(a.source, cur);
          }
          const aiSessions = [...bySource.values()].reduce((sum, v) => sum + v.sessions, 0);
          const aiConverting = [...bySource.values()].reduce((sum, v) => sum + v.converting, 0);
          for (const [source, v] of [...bySource.entries()].sort((a, b) => b[1].sessions - a[1].sessions)) {
            console.log(
              `  ${source.padEnd(24)} ${String(v.sessions).padStart(5)} sess  ${(v.sessions > 0 ? (v.engaged / v.sessions) * 100 : 0).toFixed(0).padStart(3)}% eng  ${String(v.keys).padStart(3)} keys`,
            );
          }
          // Compare with error bars. A rate off a handful of sessions is not a
          // finding, and "AI converts 2x better" off n=7 was exactly that.
          const aiProp = proportion(Math.round(aiConverting), aiSessions);
          const organicProp = proportion(Math.round(gaTotals.keyEventRate * gaTotals.sessions), gaTotals.sessions);
          console.log(
            chalk.dim(
              `  ${aiSessions} sessions (${(gaTotals.sessions > 0 ? (aiSessions / gaTotals.sessions) * 100 : 0).toFixed(1)}% of organic-search volume) · ${aiProp.k} fired a key event`,
            ),
          );
          console.log(chalk.dim(`  Conversion yield ${formatRate(aiProp)}  vs organic search ${formatRate(organicProp)}`));
          if (separable(aiProp, organicProp)) {
            const better = aiProp.rate > organicProp.rate;
            console.log(
              (better ? chalk.green : chalk.red)(
                `  Intervals do not overlap — AI-referred sessions genuinely convert ${better ? 'better' : 'worse'} than organic search.`,
              ),
            );
          } else {
            const need = sessionsNeeded(aiProp);
            console.log(
              chalk.yellow(
                `  Intervals overlap — this is NOT evidence that AI referrals convert differently${need > 0 ? `; ~${need} more AI sessions before the rate is worth reading` : ''}.`,
              ),
            );
          }
          // Volume over time. Rates at this scale swing on one session, so the
          // trend that can actually be read is the session count.
          try {
            const monthly = await getAiAssistantMonthly(fmtDate(shiftDays(endDate, -364)), fmtDate(endDate), {
              keyEventsLiveFrom,
              propertyId,
            });
            if (monthly.length > 1) {
              console.log(chalk.dim('\n  Monthly history (by session source — one definition across the whole window):'));
              const peak = Math.max(...monthly.map((m) => m.sessions), 1);
              for (const m of monthly) {
                const bar = '█'.repeat(Math.max(1, Math.round((m.sessions / peak) * 24)));
                const rate = m.measurable
                  ? m.sessions > 0
                    ? `${((m.convertingSessions / m.sessions) * 100).toFixed(0)}%`.padStart(4)
                    : '   —'
                  : chalk.dim(' n/a');
                const startedThisMonth = !!keyEventsLiveFrom && m.month === keyEventsLiveFrom.slice(0, 7);
                const flag = m.partial
                  ? chalk.dim(' (partial month)')
                  : !m.measurable
                    ? chalk.dim(' (no conversion tracking yet)')
                    : startedThisMonth
                      ? chalk.dim(` (tracking started ${keyEventsLiveFrom})`)
                      : '';
                console.log(`    ${m.month}  ${String(m.sessions).padStart(3)} sess ${chalk.cyan(bar.padEnd(24))} ${rate}${flag}`);
              }

              // Compare complete months only, three against three.
              const complete = monthly.filter((m) => !m.partial);
              if (complete.length >= 4) {
                const recent = complete.slice(-3);
                const prior = complete.slice(-6, -3);
                const sum = (rows: typeof complete) => rows.reduce((t, m) => t + m.sessions, 0);
                const recentAvg = sum(recent) / recent.length;
                const priorAvg = prior.length > 0 ? sum(prior) / prior.length : 0;
                if (priorAvg > 0) {
                  const mult = recentAvg / priorAvg;
                  const dir = mult >= 1.25 ? chalk.green('growing') : mult <= 0.8 ? chalk.red('shrinking') : chalk.yellow('flat');
                  console.log(
                    chalk.dim(
                      `    Volume ${dir}: ${recentAvg.toFixed(1)} sessions/month over ${recent.map((m) => m.month.slice(5)).join(',')} vs ${priorAvg.toFixed(1)} over ${prior.map((m) => m.month.slice(5)).join(',')} (${mult.toFixed(1)}x)`,
                    ),
                  );
                }
              }
              const unmeasurable = monthly.filter((m) => !m.measurable).length;
              if (unmeasurable > 0) {
                console.log(
                  chalk.dim(
                    `    ${unmeasurable} early month(s) show no rate: no key event fired before ${keyEventsLiveFrom}, so those months are unmeasurable rather than 0%.`,
                  ),
                );
              }
            }
          } catch (err: any) {
            console.log(chalk.dim(`  (AI trend unavailable: ${err.message?.slice(0, 80) || err})`));
          }

          const topAiPages = ai.filter((a) => a.path !== '/').sort((a, b) => b.sessions - a.sessions).slice(0, 5);
          if (topAiPages.length > 0) {
            console.log(chalk.dim('  Landing pages:'));
            for (const a of topAiPages) {
              console.log(`    ${String(a.sessions).padStart(4)} sess  ${String(a.keyEvents).padStart(2)} keys  ${chalk.dim(a.path)}  ${chalk.dim(a.source)}`);
            }
          }
        }
      } catch (err: any) {
        console.log(chalk.dim(`  (AI referrals unavailable: ${err.message?.slice(0, 80) || err})`));
      }

      // ── 3d. Content engagement on /blog/ — the site's own events ──────────

      try {
        const engagement = ENGAGEMENT_EVENTS.length
          ? await getBlogEngagementEvents(fmtDate(startDate), fmtDate(endDate), ENGAGEMENT_EVENTS, propertyId)
          : [];
        if (engagement.length > 0) {
          console.log(chalk.cyan.bold('\n3d. Content Engagement on /blog/ (site events)\n'));
          for (const e of engagement) {
            console.log(
              `  ${e.eventName.padEnd(26)} ${String(e.eventCount).padStart(5)} events ${String(e.sessions).padStart(5)} sessions`,
            );
          }
          if (ENGAGEMENT_EVENTS.includes('faq_item_expanded') && !engagement.some((e) => e.eventName === 'faq_item_expanded')) {
            console.log(
              chalk.dim(
                '  No faq_item_expanded on /blog/ this window — the accordion is instrumented (it fires on /faq) but blog readers are not opening it.',
              ),
            );
          }
          const faq = engagement.find((e) => e.eventName === 'faq_item_expanded');
          if (faq && faq.sessions > 0) {
            console.log(
              chalk.dim(
                `  Readers expanded a pipeline-generated FAQ in ${faq.sessions} session(s) (${(faq.eventCount / faq.sessions).toFixed(1)} per session) — the FAQ blocks are being used, not just indexed.`,
              ),
            );
          }
        }
      } catch (err: any) {
        console.log(chalk.dim(`  (blog engagement events unavailable: ${err.message?.slice(0, 80) || err})`));
      }
    } catch (err: any) {
      console.log(chalk.yellow(`  GA4 unavailable: ${err.message?.slice(0, 120) || err}`));
      console.log(chalk.dim('  Set site.analytics.ga4PropertyId (or GA4_PROPERTY_ID) and grant the service account Viewer on the property. Use --skip-ga to hide.'));
    }
  } else if (!skipGa && !isGa4Configured(propertyId)) {
    console.log(chalk.dim('\n  (GA4 not configured — set site.analytics.ga4PropertyId for post-click organic metrics)\n'));
  }

  const n = (base: number) => base + (gaEnabled ? 1 : 0);

  // ── 3/4. Biggest movers (position change) ───────────────────────────────

  console.log(chalk.cyan.bold(`\n${n(3)}. Biggest Position Movers (last 7d vs prior 7d)\n`));

  const { recentStart, recentEnd, priorStart, priorEnd } = adjacentWindows(7, dataEnd);

  const recentPages = await getPagePerformance(gscSiteUrl, fmtDate(recentStart), fmtDate(recentEnd), 1);
  const priorPages = await getPagePerformance(gscSiteUrl, fmtDate(priorStart), fmtDate(priorEnd), 1);

  const priorBySlug = new Map(priorPages.map(p => [p.slug, p]));
  const movers: Array<{ slug: string; posBefore: number; posAfter: number; delta: number }> = [];

  for (const page of recentPages) {
    const prior = priorBySlug.get(page.slug);
    if (prior && prior.impressions >= 5 && page.impressions >= 5) {
      movers.push({
        slug: page.slug,
        posBefore: prior.position,
        posAfter: page.position,
        delta: page.position - prior.position,
      });
    }
  }

  movers.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  if (movers.length === 0) {
    console.log(chalk.dim('  Not enough data to compare (need 2 weeks of impressions)'));
  } else {
    for (const m of movers.slice(0, 10)) {
      const dir = m.delta < 0 ? chalk.green(`▲ ${Math.abs(m.delta).toFixed(1)} positions`) : chalk.red(`▼ ${Math.abs(m.delta).toFixed(1)} positions`);
      console.log(`  ${dir.padEnd(30)}  ${m.posBefore.toFixed(1)} → ${m.posAfter.toFixed(1)}  ${chalk.dim(m.slug)}`);
    }
  }

  // ── Query shape (keyword vs question vs long NL) ───────────────────────

  console.log(chalk.cyan.bold(`\n${n(4)}. Query Shape (keyword vs question vs long NL)\n`));

  const queryRows = await querySearchAnalytics({
    siteUrl: gscSiteUrl,
    startDate: fmtDate(startDate),
    endDate: fmtDate(endDate),
    dimensions: ['query'],
    rowLimit: 5000,
  });

  // Filter out branded queries
  const brandTerms = site.analytics.brandTerms;
  const nonBranded = queryRows.filter(r => {
    const q = r.keys[0].toLowerCase();
    return !brandTerms.some(b => q.includes(b));
  });

  const shapeReport = buildQueryShapeReport(
    nonBranded.map(r => ({
      query: r.keys[0],
      impressions: r.impressions,
      clicks: r.clicks,
      position: r.position,
    })),
    6,
  );

  const shapeColors: Record<QueryShape, (s: string) => string> = {
    keyword: chalk.white,
    question: chalk.cyan,
    'long-nl': chalk.magenta,
  };

  if (shapeReport.total.queries === 0) {
    console.log(chalk.dim('  No non-branded queries in this period'));
  } else {
    console.log(chalk.dim('  Heuristic: questions = ? or who/what/how/…; long NL = 6+ tokens or 40+ chars; else keyword.\n'));
    console.log(`  ${'Shape'.padEnd(12)} ${'Queries'.padStart(8)} ${'Imp'.padStart(8)} ${'%Imp'.padStart(7)} ${'Clicks'.padStart(7)} ${'CTR'.padStart(7)} ${'Pos'.padStart(6)}`);
    console.log(chalk.dim(`  ${'─'.repeat(58)}`));

    for (const shape of QUERY_SHAPE_ORDER) {
      const b = shapeReport.buckets[shape];
      const impShare = shapeReport.total.impressions > 0
        ? (b.impressions / shapeReport.total.impressions) * 100
        : 0;
      const ctr = b.impressions > 0 ? (b.clicks / b.impressions) * 100 : 0;
      const label = shapeColors[shape](QUERY_SHAPE_LABELS[shape].padEnd(12));
      console.log(
        `  ${label} ${String(b.queries).padStart(8)} ${String(b.impressions).padStart(8)} ${impShare.toFixed(0).padStart(6)}% ${String(b.clicks).padStart(7)} ${ctr.toFixed(1).padStart(6)}% ${b.avgPosition > 0 ? b.avgPosition.toFixed(1).padStart(6) : '—'.padStart(6)}`,
      );
    }

    console.log(chalk.dim(`  ${'─'.repeat(58)}`));
    const totalCtr = shapeReport.total.impressions > 0
      ? (shapeReport.total.clicks / shapeReport.total.impressions) * 100
      : 0;
    console.log(
      chalk.bold(
        `  ${'Total'.padEnd(12)} ${String(shapeReport.total.queries).padStart(8)} ${String(shapeReport.total.impressions).padStart(8)} ${'100'.padStart(6)}% ${String(shapeReport.total.clicks).padStart(7)} ${totalCtr.toFixed(1).padStart(6)}%`,
      ),
    );

    for (const shape of QUERY_SHAPE_ORDER) {
      const b = shapeReport.buckets[shape];
      if (b.top.length === 0) continue;
      console.log(`\n  ${shapeColors[shape](QUERY_SHAPE_LABELS[shape])} — top by impressions`);
      for (const q of b.top) {
        const ctr = q.impressions > 0 ? (q.clicks / q.impressions) * 100 : 0;
        console.log(
          `    ${String(q.impressions).padStart(5)} imp  ${String(q.clicks).padStart(3)} clk  ${ctr.toFixed(1).padStart(5)}%  pos ${q.position.toFixed(1).padStart(5)}  ${chalk.dim(q.query)}`,
        );
      }
    }
  }

  // ── Query intent mix — what kind of demand we actually get ─────────────

  console.log(chalk.cyan.bold(`\n${n(4)}b. Query Intent Mix (all queries, branded included)\n`));
  {
    const brands = siteIntentBrands(siteId);
    type Agg = { queries: number; impressions: number; clicks: number; posW: number };
    const byIntent = new Map<string, Agg>();
    const unwinnable: Agg = { queries: 0, impressions: 0, clicks: 0, posW: 0 };
    const unwinnableTop: Array<{ query: string; impressions: number; brand?: string }> = [];
    const add = (a: Agg, r: { impressions: number; clicks: number; position: number }) => {
      a.queries++;
      a.impressions += r.impressions;
      a.clicks += r.clicks;
      a.posW += r.position * r.impressions;
    };
    for (const r of queryRows) {
      const res = classifyQueryIntent(r.keys[0], brands);
      const label: string = res.intent === 'navigational' && res.brandRole === 'competitor' ? 'competitor-nav' : res.intent;
      const a = byIntent.get(label) ?? { queries: 0, impressions: 0, clicks: 0, posW: 0 };
      add(a, r);
      byIntent.set(label, a);
      if (res.unwinnable) {
        add(unwinnable, r);
        unwinnableTop.push({ query: r.keys[0], impressions: r.impressions, brand: res.brand });
      }
    }
    const totalImp = [...byIntent.values()].reduce((sum, a) => sum + a.impressions, 0);
    const totalClk = [...byIntent.values()].reduce((sum, a) => sum + a.clicks, 0);
    const ORDER: string[] = ['comparison', 'transactional', 'informational', 'generic', 'branded', 'competitor-nav', 'navigational'];
    const note: Record<string, string> = {
      comparison: 'alternatives / vs — highest-value, ours to win',
      transactional: 'buy / sign up / download — closest to conversion',
      informational: 'questions — AEO + hub material',
      generic: 'short head terms',
      branded: 'our brand',
      'competitor-nav': 'someone else\'s brand + login — unwinnable',
      navigational: 'navigational',
    };
    console.log(`  ${'Intent'.padEnd(16)} ${'Queries'.padStart(8)} ${'Imp'.padStart(8)} ${'%Imp'.padStart(6)} ${'Clicks'.padStart(7)} ${'%Clk'.padStart(6)} ${'CTR'.padStart(6)} ${'Pos'.padStart(6)}`);
    console.log(chalk.dim(`  ${'─'.repeat(78)}`));
    for (const label of ORDER) {
      const a = byIntent.get(label);
      if (!a) continue;
      const c = label === 'competitor-nav' ? chalk.red : label === 'comparison' || label === 'transactional' ? chalk.green : chalk.white;
      console.log(
        `  ${c(label.padEnd(16))} ${String(a.queries).padStart(8)} ${String(a.impressions).padStart(8)} ${(totalImp > 0 ? (a.impressions / totalImp) * 100 : 0).toFixed(0).padStart(5)}% ${String(a.clicks).padStart(7)} ${(totalClk > 0 ? (a.clicks / totalClk) * 100 : 0).toFixed(0).padStart(5)}% ${(a.impressions > 0 ? (a.clicks / a.impressions) * 100 : 0).toFixed(1).padStart(5)}% ${(a.impressions > 0 ? a.posW / a.impressions : 0).toFixed(1).padStart(6)}  ${chalk.dim(note[label] ?? '')}`,
      );
    }
    if (unwinnable.impressions > 0) {
      console.log(
        chalk.dim(
          `\n  ${(totalImp > 0 ? (unwinnable.impressions / totalImp) * 100 : 0).toFixed(0)}% of impressions are competitor-navigational (${unwinnable.clicks} clicks) — they inflate "impressions" and depress CTR without being winnable:`,
        ),
      );
      for (const q of unwinnableTop.sort((a, b) => b.impressions - a.impressions).slice(0, 5)) {
        console.log(`    ${String(q.impressions).padStart(5)} imp  ${chalk.dim(q.query)}${q.brand ? chalk.dim(`  (${q.brand})`) : ''}`);
      }
    }
  }

  // ── Top query clusters ────────────────────────────────────────────────

  console.log(chalk.cyan.bold(`\n${n(5)}. Top Query Clusters\n`));

  // Simple keyword clustering: extract top words by impression weight
  const wordImpressions = new Map<string, number>();
  const stopwords = new Set(['the', 'a', 'an', 'is', 'are', 'do', 'does', 'how', 'what', 'why', 'which', 'best', 'top', 'for', 'to', 'in', 'on', 'of', 'and', 'or', 'with', 'that', 'your', 'you', 'my', 'i', 'it', 'can', 'not', 'no', 'from', 'there', 'them', 'they']);

  for (const row of nonBranded) {
    const words = row.keys[0].toLowerCase().split(/\s+/).filter(w => w.length > 3 && !stopwords.has(w));
    for (const word of words) {
      wordImpressions.set(word, (wordImpressions.get(word) ?? 0) + row.impressions);
    }
  }

  const topWords = [...wordImpressions.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15);

  for (const [word, imp] of topWords) {
    const bar = '█'.repeat(Math.min(30, Math.round(imp / 10)));
    console.log(`  ${word.padEnd(20)} ${String(imp).padStart(5)} imp  ${chalk.cyan(bar)}`);
  }

  // ── New queries (appeared in last 7 days but not prior window) ────────

  console.log(chalk.cyan.bold(`\n${n(6)}. New Queries (last 7 days)\n`));

  const recentQueryRows = await querySearchAnalytics({
    siteUrl: gscSiteUrl,
    startDate: fmtDate(recentStart),
    endDate: fmtDate(recentEnd),
    dimensions: ['query'],
    rowLimit: 5000,
  });

  // Prior set ends the day before the recent window starts — no shared day.
  const priorQueryRows = await querySearchAnalytics({
    siteUrl: gscSiteUrl,
    startDate: fmtDate(startDate),
    endDate: fmtDate(shiftDays(recentStart, -1)),
    dimensions: ['query'],
    rowLimit: 5000,
  });

  const priorQueries = new Set(priorQueryRows.map(r => r.keys[0].toLowerCase()));
  const newQueries = recentQueryRows
    .filter(r => !priorQueries.has(r.keys[0].toLowerCase()))
    .filter(r => !brandTerms.some(b => r.keys[0].toLowerCase().includes(b)))
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, 10);

  if (newQueries.length === 0) {
    console.log(chalk.dim('  No new non-branded queries in the last 7 days'));
  } else {
    for (const q of newQueries) {
      const shape = classifyQueryShape(q.keys[0]);
      const tag = shape === 'keyword' ? 'kw' : shape === 'question' ? 'q?' : 'nl';
      console.log(`  ${String(q.impressions).padStart(4)} imp  pos ${q.position.toFixed(1).padStart(5)}  ${chalk.dim(tag.padEnd(2))}  ${chalk.dim(q.keys[0])}`);
    }
  }

  // ── Optimization status ───────────────────────────────────────────────

  console.log(chalk.cyan.bold(`\n${n(7)}. Optimization Status\n`));

  // Queue status (queues are keyed by cluster ID, not content-type name)
  let totalQueued = 0;
  let totalDone = 0;
  for (const queueId of listQueueIds(siteId)) {
    totalQueued += listQueue(siteId, queueId).length;
    totalDone += listDone(siteId, queueId).length;
  }

  console.log(`  Queue:     ${chalk.cyan(String(totalQueued))} entries pending, ${totalDone} articles published`);

  // Meta optimization log
  const metaLogPath = join('sites', siteId, 'meta-optimization-log.json');
  if (existsSync(metaLogPath)) {
    const metaLog: Array<{ slug: string; date: string }> = JSON.parse(readFileSync(metaLogPath, 'utf-8'));
    const recent = metaLog.filter(e => Date.now() - new Date(e.date).getTime() < 7 * 86400000);
    console.log(`  Meta opt:  ${chalk.cyan(String(metaLog.length))} total, ${recent.length} in last 7 days`);
  } else {
    console.log(chalk.dim('  Meta opt:  no history'));
  }

  // Content optimization log
  const contentLogPath = join('sites', siteId, 'content-optimization-log.json');
  if (existsSync(contentLogPath)) {
    const contentLog: Array<{ slug: string; date: string; sanityDraftId: string }> = JSON.parse(readFileSync(contentLogPath, 'utf-8'));
    const pendingDrafts = contentLog.filter(e => e.sanityDraftId);
    console.log(`  Content:   ${chalk.cyan(String(contentLog.length))} enhanced, ${pendingDrafts.length} drafts pending review`);
  } else {
    console.log(chalk.dim('  Content:   no history'));
  }

  // AEO history
  const aeoHistoryPath = join('sites', siteId, 'aeo-history.json');
  if (existsSync(aeoHistoryPath)) {
    const aeoHistory: Array<{
      scannedAt: string;
      ownVisibility: number;
      totalQueries: number;
      scope?: 'full' | 'partial';
      panelId?: string;
      aioPresent?: number;
      aioOwnDomainCitationRate?: number | null;
    }> = JSON.parse(readFileSync(aeoHistoryPath, 'utf-8'));
    // Full-panel scans only — a --cluster run would otherwise read as "0% across 7 queries".
    let panelSize: number | undefined;
    try {
      panelSize = loadBenchmarks(siteId).length || undefined;
    } catch {
      /* no panel file — fall back to history-relative sizing */
    }
    const latest = findLastFullSnapshot(aeoHistory, { panelSize });
    const newest = aeoHistory[aeoHistory.length - 1];
    const newerPartial = newest && newest !== latest ? newest : null;
    if (latest) {
      const scanDate = latest.scannedAt.split('T')[0];
      const aioBit =
        latest.aioPresent != null && latest.aioOwnDomainCitationRate != null
          ? chalk.dim(` · AIO cite ${((latest.aioOwnDomainCitationRate) * 100).toFixed(1)}% of ${latest.aioPresent}`)
          : '';
      console.log(`  AEO:       ${chalk.cyan(`${(latest.ownVisibility * 100).toFixed(1)}%`)} visibility across ${latest.totalQueries} queries (last scan: ${scanDate})${aioBit}${newerPartial ? chalk.dim(` · partial scan ${newerPartial.scannedAt.split('T')[0]} (n=${newerPartial.totalQueries}) ignored`) : ''}`);
    }
  } else {
    console.log(chalk.dim('  AEO:       no scan history'));
  }

  // ── Domain snapshot (shared SEO model) ────────────────────────────────

  if (!skipSnapshot) {
    try {
      const clusterByPageId: Record<string, string | null> = {};
      try {
        for (const c of loadClusters(siteId)) {
          if (c.hubSlug) clusterByPageId[c.hubSlug] = c.id;
          for (const s of c.spokes) {
            clusterByPageId[s.slug] = c.id;
          }
        }
      } catch {
        /* no clusters.json */
      }

      const snapshot = buildSeoSnapshot({
        siteId,
        domain: site.domain,
        startDate: fmtDate(startDate),
        endDate: fmtDate(endDate),
        windowLabel: `${weeks}w`,
        gscPages: pages.map((p) => ({
          slug: p.slug,
          page: p.page,
          impressions: p.impressions,
          clicks: p.clicks,
          ctr: p.ctr,
          position: p.position,
        })),
        ga4Landings: gaLandings,
        gscConfigured: true,
        ga4Configured: gaEnabled && !!organicTotals,
        organicTotals,
        ga4Conversions: conversionJoin,
        opportunityRules: { ...DEFAULT_OPPORTUNITY_RULES, expectedCtr: curveFn },
        queryShape: queryShapeForSnapshot(shapeReport),
        clusterByPageId,
      });

      const path = writeSeoSnapshot(snapshot);
      const topOpps = snapshot.opportunities
        .filter((o) => o.type !== 'thin')
        .slice(0, 5);

      console.log(chalk.cyan.bold(`\n${n(8)}. SEO Snapshot\n`));
      console.log(`  Wrote ${chalk.dim(path)}`);
      console.log(
        chalk.dim(
          `  ${snapshot.pages.length} pages · ${snapshot.opportunities.length} opportunities · window ${snapshot.meta.window.id}`,
        ),
      );
      if (topOpps.length > 0) {
        console.log(chalk.dim('  Top opportunities:'));
        for (const o of topOpps) {
          console.log(
            `    ${chalk.yellow(o.type.padEnd(12))} score ${o.score.toFixed(2)}  ${chalk.dim(o.pageId)}`,
          );
        }
      }
    } catch (err: any) {
      console.log(chalk.yellow(`\n  Snapshot write failed: ${err.message?.slice(0, 120) || err}`));
    }
  }

  console.log(chalk.bold(`\n=== Report complete ===\n`));
}

main().catch((err) => {
  console.error(chalk.red(err.message));
  process.exit(1);
});
