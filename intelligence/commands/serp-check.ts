#!/usr/bin/env tsx
/**
 * Zero-Click SERP Diagnosis — why do we rank well and still get no clicks?
 *
 * Costs Firecrawl credits (one Google page per query checked, 5 credits, Cloro via Alexandria) — everything else is GSC.
 *
 * Ranking in the top few results with ~0 clicks usually is not a snippet problem.
 * Something above the organic result is absorbing the click: an AI Overview, a
 * featured snippet / answer box, a knowledge panel, or a wall of People Also Ask.
 * This pulls the live SERP for those queries and reports what is actually up there,
 * so the fix is chosen on evidence instead of guessed at.
 *
 * Selection: queries with >= --min-impressions, position <= --max-position, and
 * CTR at or below --max-ctr. Sorted by impressions, capped by --limit — the cap
 * is what bounds Firecrawl spend, so it is reported explicitly.
 *
 * Two limits worth knowing before trusting a clean result:
 *
 *  1. AI Overview coverage from Serper is UNUSABLE. Measured 2026-09-08: Serper
 *     `/search` returned no `aiOverview` key on 0 of 8 queries that DataForSEO
 *     showed carrying one at rank 1. When DataForSEO is configured this command
 *     uses `getAiOverview` (`load_async_ai_overview: true`) for the AIO absorber
 *     and citation check. Serper is kept for organic rank, PAA, and Reddit.
 *     Absence of 'AI Overview' from Serper-only runs is not evidence.
 *  2. SERPs are volatile. Repeat runs of the same query minutes apart can return a
 *     different feature set (a 4-item PAA block appearing and vanishing is common).
 *     Treat a single run as a sample, not a measurement.
 *
 * Usage:
 *   npm run serp-check                       # top 10 qualifying queries
 *   npm run serp-check -- --limit 20
 *   npm run serp-check -- --max-position 5   # only near-top rankings
 *   npm run serp-check -- --query "espresso machine without a milk frother"
 *   npm run serp-check -- --dry-run          # list what it WOULD check, no spend
 *   npm run serp-check -- --json
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { querySearchAnalytics } from '../../shared/lib/gsc.js';
import { getSite } from '../../shared/sites/registry.js';
import { requireGscSiteUrl } from '../../shared/sites/analytics.js';
import { GOOGLE_SEARCH_CREDITS, searchGoogleRaw, type RawSerpFeatures } from '../../shared/lib/serper.js';
import { isFirecrawlConfigured } from '../../shared/lib/alexandria.js';
import { getAiOverview, isDataForSeoConfigured } from '../../shared/lib/dataforseo.js';
import { fmtDate, lookbackWindow } from '../dates.js';

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getSiteDir } from '../../shared/sites/registry.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';
const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    days: { type: 'string', default: '28' },
    'min-impressions': { type: 'string', default: '30' },
    'max-position': { type: 'string', default: '10' },
    'max-ctr': { type: 'string', default: '0.005' },
    limit: { type: 'string', default: '10' },
    query: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const days = parseInt(String(args.days ?? '28'), 10);
const minImpressions = parseInt(String(args['min-impressions'] ?? '30'), 10);
const maxPosition = parseFloat(String(args['max-position'] ?? '10'));
const maxCtr = parseFloat(String(args['max-ctr'] ?? '0.005'));
const limit = parseInt(String(args.limit ?? '10'), 10);
const singleQuery = args.query as string | undefined;
const dryRun = (args['dry-run'] ?? false) as boolean;
const asJson = (args.json ?? false) as boolean;

interface Candidate {
  query: string;
  impressions: number;
  clicks: number;
  ctr: number;
  position: number;
}

type Absorber = 'ai-overview' | 'answer-box' | 'knowledge-graph' | 'paa-wall' | 'crowded-organic' | 'none-found';

export interface SerpDiagnosis extends Candidate {
  absorbers: Absorber[];
  /** where our domain actually sits in the live organic results, if present */
  ourOrganicPosition: number | null;
  /** whether our domain is cited inside the AI Overview */
  citedInAiOverview: boolean;
  /** How the AIO signal was measured. Serper-only is not evidence of absence. */
  aioSource?: 'dataforseo' | 'serper' | 'none';
  paaCount: number;
  aboveUs: string[];
  featureKeys: string[];
  /** Reddit threads in the live top 10 — the zero-click fix is often a helpful comment there, not a new title. */
  redditThreads: Array<{ url: string; position: number; aboveUs: boolean }>;
}

function diagnose(
  candidate: Candidate,
  serp: RawSerpFeatures,
  ourDomain: string,
): SerpDiagnosis {
  const absorbers: Absorber[] = [];

  if (serp.aiOverview) absorbers.push('ai-overview');
  if (serp.answerBox) absorbers.push('answer-box');
  if (serp.knowledgeGraph) absorbers.push('knowledge-graph');
  if (serp.peopleAlsoAsk.length >= 4) absorbers.push('paa-wall');

  const ourIdx = serp.organic.findIndex(r => ourDomain && r.url.includes(ourDomain));
  const ourOrganicPosition = ourIdx >= 0 ? serp.organic[ourIdx].position : null;

  // Even with no SERP features, sitting behind several strong results is its own
  // explanation — flag it rather than reporting "nothing found".
  if (absorbers.length === 0 && ourOrganicPosition !== null && ourOrganicPosition > 3) {
    absorbers.push('crowded-organic');
  }
  if (absorbers.length === 0) absorbers.push('none-found');

  const citedInAiOverview = Boolean(
    ourDomain && serp.aiOverview?.sources?.some(s => s.includes(ourDomain)),
  );

  const aboveUs = ourIdx > 0 ? serp.organic.slice(0, ourIdx).map(r => r.url) : [];
  const redditThreads = serp.organic
    .filter(r => /^https?:\/\/([a-z0-9-]+\.)?reddit\.com\//i.test(r.url))
    .map(r => ({ url: r.url, position: r.position, aboveUs: ourOrganicPosition === null || r.position < ourOrganicPosition }));

  return {
    ...candidate,
    absorbers,
    ourOrganicPosition,
    citedInAiOverview,
    paaCount: serp.peopleAlsoAsk.length,
    aboveUs,
    featureKeys: serp.featureKeys,
    redditThreads,
    aioSource: serp.aiOverview ? 'serper' : 'none',
  };
}

const ABSORBER_LABEL: Record<Absorber, string> = {
  'ai-overview': 'AI Overview',
  'answer-box': 'Featured snippet',
  'knowledge-graph': 'Knowledge panel',
  'paa-wall': 'People Also Ask wall',
  'crowded-organic': 'Crowded organic',
  'none-found': 'No feature found',
};

const ABSORBER_COLOR: Record<Absorber, (s: string) => string> = {
  'ai-overview': chalk.red,
  'answer-box': chalk.yellow,
  'knowledge-graph': chalk.yellow,
  'paa-wall': chalk.yellow,
  'crowded-organic': chalk.dim,
  'none-found': chalk.dim,
};

async function main() {
  const site = getSite(siteId);
  const gscSiteUrl = requireGscSiteUrl(site);
  const ourDomain = gscSiteUrl.replace(/^sc-domain:/, '').replace(/^https?:\/\//, '').replace(/\/$/, '');

  let candidates: Candidate[];

  if (singleQuery) {
    // Explicit query: still pull its GSC numbers so the report has context.
    const rows = await querySearchAnalytics({
      siteUrl: gscSiteUrl,
      startDate: fmtDate(lookbackWindow(days).startDate),
      endDate: fmtDate(lookbackWindow(days).endDate),
      dimensions: ['query'],
      rowLimit: 5000,
    });
    const match = rows.find(r => r.keys[0].toLowerCase() === singleQuery.toLowerCase());
    candidates = [{
      query: singleQuery,
      impressions: match?.impressions ?? 0,
      clicks: match?.clicks ?? 0,
      ctr: match?.ctr ?? 0,
      position: match?.position ?? 0,
    }];
  } else {
    const { startDate, endDate } = lookbackWindow(days);
    const rows = await querySearchAnalytics({
      siteUrl: gscSiteUrl,
      startDate: fmtDate(startDate),
      endDate: fmtDate(endDate),
      dimensions: ['query'],
      rowLimit: 5000,
    });

    candidates = rows
      .map(r => ({
        query: r.keys[0],
        impressions: r.impressions,
        clicks: r.clicks,
        ctr: r.ctr,
        position: r.position,
      }))
      .filter(c => c.impressions >= minImpressions && c.position <= maxPosition && c.ctr <= maxCtr)
      .sort((a, b) => b.impressions - a.impressions);
  }

  const totalQualifying = candidates.length;
  const toCheck = candidates.slice(0, limit);

  console.log(chalk.bold(`\n=== Zero-Click SERP Diagnosis — ${siteId} ===`));
  if (!singleQuery) {
    console.log(chalk.dim(
      `Selection: >=${minImpressions} imp · pos <= ${maxPosition} · CTR <= ${(maxCtr * 100).toFixed(2)}% (${days}d)`,
    ));
  }
  console.log(chalk.dim(`${totalQualifying} qualifying · checking ${toCheck.length} (Google: ${toCheck.length} searches, ~${toCheck.length * GOOGLE_SEARCH_CREDITS} Firecrawl credits${isDataForSeoConfigured() ? ` · AI Overview: +2 credits each` : ''})`));
  if (totalQualifying > toCheck.length) {
    console.log(chalk.yellow(`  Capped by --limit ${limit} — ${totalQualifying - toCheck.length} qualifying queries not checked.`));
  }

  if (toCheck.length === 0) {
    console.log(chalk.green('\n  Nothing qualifies — no high-impression zero-click queries in range.'));
    return;
  }

  if (dryRun) {
    console.log(chalk.cyan.bold('\nWould check (no Firecrawl spend):\n'));
    for (const c of toCheck) {
      console.log(`  ${String(c.impressions).padStart(4)} imp  ${String(c.clicks).padStart(2)} clk  pos ${c.position.toFixed(1).padStart(5)}  ${c.query}`);
    }
    console.log();
    return;
  }

  if (!isFirecrawlConfigured()) {
    console.error(chalk.red('FIRECRAWL_API_KEY not set (npm run doctor): the live SERP comes from Firecrawl.'));
    process.exit(1);
  }

  const useAio = isDataForSeoConfigured();
  if (!useAio) {
    console.log(chalk.yellow(`  DataForSEO unset — no AI Overview check (the Google search does not request it; treat absence as inconclusive).`));
  }

  const results: SerpDiagnosis[] = [];
  for (const [i, c] of toCheck.entries()) {
    process.stderr.write(chalk.dim(`  [${i + 1}/${toCheck.length}] ${c.query.slice(0, 60)}…\n`));
    try {
      const serp = await searchGoogleRaw(c.query);
      const d = diagnose(c, serp, ourDomain);
      if (useAio) {
        try {
          const aio = await getAiOverview(c.query);
          d.aioSource = 'dataforseo';
          d.absorbers = d.absorbers.filter((a) => a !== 'ai-overview' && a !== 'none-found');
          if (aio.present) {
            d.absorbers.unshift('ai-overview');
            d.citedInAiOverview = aio.references.some(
              (r) =>
                (ourDomain && r.domain.includes(ourDomain)) ||
                (ourDomain && r.url.toLowerCase().includes(ourDomain.toLowerCase())),
            );
          } else if (d.absorbers.length === 0) {
            d.absorbers.push('none-found');
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(chalk.dim(`    AIO lookup failed: ${message.slice(0, 120)}`));
        }
      }
      results.push(d);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(chalk.red(`    failed: ${message}`));
      if (/credit/i.test(message)) {
        console.error(chalk.red('  Firecrawl account has no credits — stopping here (top up the plan, then re-run).'));
        break;
      }
    }
  }

  if (asJson) {
    console.log(JSON.stringify({ site: siteId, checked: results.length, qualifying: totalQualifying, results }, null, 2));
    return;
  }

  for (const r of results) {
    console.log(
      `\n  ${chalk.bold(r.query)}  ${chalk.dim(`${r.impressions} imp · ${r.clicks} clk · GSC pos ${r.position.toFixed(1)}`)}`,
    );
    const labels = r.absorbers.map(a => ABSORBER_COLOR[a](ABSORBER_LABEL[a]));
    console.log(`      absorbing: ${labels.join(', ')}`);
    console.log(
      `      live organic pos: ${r.ourOrganicPosition ?? chalk.red('not in top 10')}` +
        `   PAA: ${r.paaCount}` +
        (r.absorbers.includes('ai-overview')
          ? `   AIO cites us: ${r.citedInAiOverview ? chalk.green('yes') : chalk.red('no')}`
          : ''),
    );
    if (r.aboveUs.length > 0) {
      console.log(chalk.dim(`      above us: ${r.aboveUs.slice(0, 3).map(u => u.replace(/^https?:\/\//, '').split('/')[0]).join(', ')}`));
    }
    for (const t of r.redditThreads) {
      console.log(`      ${chalk.magenta('reddit')} pos ${t.position}${t.aboveUs ? chalk.yellow(' (above us)') : ''}  ${chalk.dim(t.url)}`);
    }
  }

  // SERP → Reddit bridge: threads that outrank us for queries we already
  // earn impressions on are the highest-leverage outreach targets there are.
  const threads = results.flatMap(r => r.redditThreads.map(t => ({
    url: t.url,
    query: r.query,
    serpPosition: t.position,
    ourOrganicPosition: r.ourOrganicPosition,
    impressions: r.impressions,
    aboveUs: t.aboveUs,
  })));
  if (threads.length > 0) {
    const researchDir = resolve(getSiteDir(siteId), 'research');
    mkdirSync(researchDir, { recursive: true });
    const file = resolve(researchDir, 'serp-reddit-threads.json');
    const prev: Record<string, any> = existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) : {};
    const today = new Date().toISOString().slice(0, 10);
    for (const t of threads) {
      const cur = prev[t.url] ?? { url: t.url, firstSeen: today, queries: [] as any[] };
      cur.lastSeen = today;
      cur.queries = [...cur.queries.filter((q: any) => q.query !== t.query), { query: t.query, serpPosition: t.serpPosition, ourOrganicPosition: t.ourOrganicPosition, impressions: t.impressions, aboveUs: t.aboveUs }];
      cur.maxImpressions = Math.max(...cur.queries.map((q: any) => q.impressions));
      prev[t.url] = cur;
    }
    writeFileSync(file, JSON.stringify(prev, null, 2) + '\n');

    // A JSON blob is a poor briefing document. Rebuild a readable ranking from
    // the MERGED set (not just this run) so the file is always the full picture.
    const all = Object.values(prev) as Array<{
      url: string;
      firstSeen: string;
      lastSeen: string;
      maxImpressions: number;
      queries: Array<{ query: string; serpPosition: number; ourOrganicPosition: number | null; impressions: number; aboveUs: boolean }>;
    }>;
    const ranked = all
      .map((t) => ({ ...t, totalImpressions: t.queries.reduce((sum, q) => sum + q.impressions, 0) }))
      .sort((a, b) => b.totalImpressions - a.totalImpressions);
    const subredditOf = (u: string) => u.match(/reddit\.com\/(r\/[^/]+)/i)?.[1] ?? 'reddit';
    const titleOf = (u: string) => (u.split('/comments/')[1]?.split('/')[1] ?? u).replace(/_/g, ' ');
    const outranksUs = ranked.filter((t) => t.queries.some((q) => q.aboveUs)).length;
    const allQueries = new Set(ranked.flatMap((t) => t.queries.map((q) => q.query)));

    const md = [
      `# Reddit threads ranking for our queries — ${today}`,
      '',
      `${ranked.length} thread(s) tracked · ${outranksUs} outrank us on at least one query · ` +
        `${ranked.reduce((sum, t) => sum + t.totalImpressions, 0)} impressions at stake across ${allQueries.size} queries.`,
      '',
      'These are the pages winning searches we already appear for. Answering in-thread as a participant is the lever:',
      'it earns the citation, the referral click and the AEO mention at once. Do not paste marketing copy.',
      '',
      '| Impressions | Subreddit | Thread | Their rank | Our rank | Queries |',
      '|---|---|---|---|---|---|',
      ...ranked.map((t) => {
        const best = [...t.queries].sort((a, b) => b.impressions - a.impressions)[0];
        const ours = best.ourOrganicPosition === null ? '**not in top 10**' : `#${best.ourOrganicPosition}`;
        return `| ${t.totalImpressions} | ${subredditOf(t.url)} | [${titleOf(t.url).slice(0, 58)}](${t.url}) | #${best.serpPosition} | ${ours} | ${t.queries.length} |`;
      }),
      '',
      '## Detail',
      '',
      ...ranked.flatMap((t) => [
        `### ${subredditOf(t.url)} — ${t.totalImpressions} impressions`,
        '',
        `<${t.url}>`,
        '',
        `First seen ${t.firstSeen} · last seen ${t.lastSeen}`,
        '',
        '| Query | Impressions | Their rank | Our rank |',
        '|---|---|---|---|',
        ...[...t.queries]
          .sort((a, b) => b.impressions - a.impressions)
          .map(
            (q) =>
              `| ${q.query} | ${q.impressions} | #${q.serpPosition} | ${q.ourOrganicPosition === null ? 'not in top 10' : `#${q.ourOrganicPosition}`} |`,
          ),
        '',
      ]),
    ].join('\n');
    const mdFile = resolve(researchDir, 'serp-reddit-outreach.md');
    writeFileSync(mdFile, md + '\n');

    console.log(chalk.magenta.bold(`\n  ${threads.length} Reddit thread(s) rank for these queries — ${threads.filter(t => t.aboveUs).length} above us.`));
    console.log(chalk.dim(`  ${file} (merged, ${Object.keys(prev).length} threads total)`));
    console.log(chalk.dim(`  ${mdFile} — readable ranking, regenerated from the full set`));
  }

  const counts = new Map<Absorber, number>();
  for (const r of results) for (const a of r.absorbers) counts.set(a, (counts.get(a) ?? 0) + 1);

  console.log(chalk.bold(`\n\nSummary`));
  console.log(`  ${results.length} queries checked`);
  for (const [a, n] of [...counts.entries()].sort((x, y) => y[1] - x[1])) {
    console.log(`  ${String(n).padStart(2)} × ${ABSORBER_LABEL[a]}`);
  }
  const aio = results.filter(r => r.absorbers.includes('ai-overview'));
  const uncited = aio.filter(r => !r.citedInAiOverview);
  if (uncited.length > 0) {
    console.log(chalk.red(`\n  ${uncited.length} query(s) have an AI Overview that does NOT cite you.`));
    console.log(chalk.dim(`  That is an AEO problem, not a title/meta problem — npm run aeo-monitor.`));
  }
  if (aio.length === 0) {
    const viaDfs = results.some((r) => r.aioSource === 'dataforseo');
    if (viaDfs) {
      console.log(chalk.dim(`\n  No AI Overview present (DataForSEO) for any query checked.`));
    } else {
      console.log(chalk.dim(`\n  No AI Overview checked — treat as inconclusive, not clean. The Google search`));
      console.log(chalk.dim(`  does not request the AI Overview block. Configure DataForSEO or spot-check by hand.`));
    }
  }
  console.log();
}

main().catch(err => {
  console.error(chalk.red(err instanceof Error ? err.message : String(err)));
  process.exit(1);
});
