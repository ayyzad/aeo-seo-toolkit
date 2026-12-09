/**
 * Indexation Audit — is Google actually serving the pages we publish?
 *
 * Every other report here measures pages Google already serves, which silently
 * excludes the ones it never indexed. Those are invisible everywhere else and
 * earn nothing: on the first run, three articles published five months earlier
 * had never received a single impression because Google had no record of them.
 *
 * Free (Search Console URL Inspection API, 2,000/day). Also checks the
 * agent-readiness plumbing per page, since `npx is-agentic` only scores the
 * domain and a new post can regress markdown negotiation or JSON-LD unnoticed.
 *
 * Usage:
 *   npm run indexation
 *   npm run indexation -- --stale-days 60      # flag pages not crawled in 60d
 *   npm run indexation -- --agent-check        # also verify markdown + JSON-LD per page
 *   npm run indexation -- --limit 10           # cap quota spend
 *   npm run indexation -- --json
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { requireGscSiteUrl } from '../../shared/sites/analytics.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';
import { getContentStore } from '../../shared/content/index.js';
import { getPageTotals } from '../../shared/lib/gsc.js';
import { mapLimit } from '../../shared/lib/concurrency.js';
import { inspectUrl, isFatalInspectionError } from '../../shared/lib/url-inspection.js';
import { buildStatus, summarize, ISSUE_LABEL, ISSUE_FIX, ISSUE_ORDER, type PageIndexStatus } from '../indexation-lib.js';
import { fmtDate, lookbackWindow, shiftDays, gscDataEnd } from '../dates.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    'stale-days': { type: 'string' },
    limit: { type: 'string' },
    'agent-check': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    days: { type: 'string' },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const staleDays = parseInt(String(args['stale-days'] ?? '60'), 10);
const limit = args.limit ? parseInt(String(args.limit), 10) : undefined;
const agentCheck = Boolean(args['agent-check']);
const asJson = Boolean(args.json);
const days = parseInt(String(args.days ?? '180'), 10);

interface AgentReadiness {
  slug: string;
  markdown: boolean;
  jsonLdTypes: string[];
  hasArticle: boolean;
  hasFaq: boolean;
  error?: string;
}

/**
 * Per-page agent readiness: does the URL serve markdown to an agent that asks,
 * and does it carry Article + FAQPage JSON-LD? `is-agentic` grades the domain,
 * so a single post regressing these would never show up in that score.
 */
async function checkAgentReadiness(url: string, slug: string): Promise<AgentReadiness> {
  try {
    const md = await fetch(url, { headers: { Accept: 'text/markdown' } });
    const markdown = (md.headers.get('content-type') ?? '').includes('text/markdown');
    const html = await (await fetch(url)).text();
    const types = [...new Set([...html.matchAll(/"@type"\s*:\s*"([A-Za-z]+)"/g)].map((m) => m[1]))];
    return {
      slug,
      markdown,
      jsonLdTypes: types,
      hasArticle: types.includes('Article') || types.includes('BlogPosting'),
      hasFaq: types.includes('FAQPage'),
    };
  } catch (err: any) {
    return { slug, markdown: false, jsonLdTypes: [], hasArticle: false, hasFaq: false, error: String(err?.message ?? err).slice(0, 80) };
  }
}

async function main() {
  const site = getSite(siteId);
  const gscSiteUrl = requireGscSiteUrl(site);

  const store = await getContentStore(site);
  // Published posts, newest first.
  const slugs: string[] = (await store.listSlugs({ status: 'published' })).filter(Boolean);
  const targets = (limit ? slugs.slice(0, limit) : slugs).map((slug) => ({
    slug,
    url: `https://${site.domain}/blog/${slug}`,
  }));

  if (!asJson) {
    console.log(chalk.bold(`\n=== Indexation Audit — ${site.displayName} ===`));
    console.log(
      chalk.dim(
        `${targets.length} published post(s) · impressions over ${days}d · stale = not crawled in ${staleDays}d`,
      ),
    );
    console.log(chalk.dim('Search Console URL Inspection — free, 2,000/day quota\n'));
  }

  // Impressions per page, so "not indexed" can be split into "never earned
  // anything" and "used to rank and dropped out".
  const { startDate, endDate } = lookbackWindow(days);
  let impressionsBySlug = new Map<string, number>();
  try {
    const totals = await getPageTotals(gscSiteUrl, fmtDate(startDate), fmtDate(endDate), {
      blogOnly: true,
      minImpressions: 1,
    });
    impressionsBySlug = new Map(totals.map((t) => [t.slug || t.path.replace('/blog/', ''), t.impressions]));
  } catch (err: any) {
    if (!asJson) console.log(chalk.yellow(`  (GSC impressions unavailable: ${err.message?.slice(0, 80)})\n`));
  }

  const staleBefore = fmtDate(shiftDays(gscDataEnd(), -staleDays));
  let stopped = false;
  let done = 0;

  const statuses: PageIndexStatus[] = await mapLimit(targets, 3, async (t) => {
    if (stopped) {
      return buildStatus(t.slug, { url: t.url, verdict: 'ERROR', coverageState: '', lastCrawlTime: '', googleCanonical: '', userCanonical: '', robotsTxtState: '', indexingState: '', pageFetchState: '', sitemaps: [], error: 'skipped (quota)' }, {});
    }
    const inspection = await inspectUrl(gscSiteUrl, t.url);
    if (inspection.error && isFatalInspectionError(inspection.error)) {
      stopped = true;
      console.error(chalk.red(`\n  Stopping: ${inspection.error}`));
    }
    done++;
    if (!asJson && done % 10 === 0) process.stderr.write(chalk.dim(`  inspected ${done}/${targets.length}\n`));
    return buildStatus(t.slug, inspection, { impressions: impressionsBySlug.get(t.slug) ?? 0, staleBefore });
  });

  const summary = summarize(statuses);

  let agent: AgentReadiness[] = [];
  if (agentCheck) {
    agent = await mapLimit(targets, 4, (t) => checkAgentReadiness(t.url, t.slug));
  }

  if (asJson) {
    console.log(JSON.stringify({ site: siteId, checkedAt: new Date().toISOString(), summary, statuses, agent }, null, 2));
    return;
  }

  // ── Report ──────────────────────────────────────────────────────────────
  const indexedPct = summary.total > 0 ? (summary.indexed / summary.total) * 100 : 0;
  const color = indexedPct >= 95 ? chalk.green : indexedPct >= 85 ? chalk.yellow : chalk.red;
  console.log(color.bold(`  ${summary.indexed}/${summary.total} indexed at the inspected URL (${indexedPct.toFixed(0)}%)\n`));

  for (const issue of ISSUE_ORDER) {
    if (issue === 'ok') continue;
    const rows = summary.byIssue[issue];
    if (rows.length === 0) continue;
    console.log(chalk.yellow.bold(`${ISSUE_LABEL[issue]} (${rows.length})`));
    for (const r of rows) {
      const imp = issue === 'redirect'
        ? chalk.dim(`${r.impressions} historical imp`)
        : r.impressions > 0 ? chalk.red(`${r.impressions} imp lost`) : chalk.dim('never ranked');
      const destination = issue === 'redirect' && r.googleCanonical ? chalk.dim(`  → ${r.googleCanonical}`) : '';
      console.log(`  ${r.slug.padEnd(58)} ${imp}${destination}${r.error ? chalk.dim(`  ${r.error}`) : ''}`);
    }
    console.log(chalk.dim(`  → ${ISSUE_FIX[issue]}\n`));
  }

  if (summary.earningNothing.length > 0) {
    console.log(chalk.red.bold(`Produced but never seen (${summary.earningNothing.length})`));
    console.log(
      chalk.dim(
        '  These were researched, written, illustrated and published — and have never received a single impression,\n  because Google is not serving them. No new article helps until these are discoverable.\n',
      ),
    );
  }

  if (summary.lostGround.length > 0) {
    console.log(chalk.red.bold(`Dropped out of the index (${summary.lostGround.length})`));
    for (const r of summary.lostGround) {
      console.log(`  ${String(r.impressions).padStart(5)} imp before  ${r.slug}  ${chalk.dim(r.coverageState)}`);
    }
    console.log(
      chalk.dim(
        '  A decay report reads these as "content decay" and suggests a rewrite. They are deindexed — different fix.\n',
      ),
    );
  }

  if (summary.stale.length > 0) {
    console.log(chalk.cyan.bold(`Indexed but not crawled in ${staleDays}d (${summary.stale.length})`));
    for (const r of summary.stale.slice(0, 10)) {
      console.log(`  last crawl ${r.lastCrawlTime.slice(0, 10)}  ${r.slug}`);
    }
    console.log(chalk.dim('  Update the page or add internal links to earn a recrawl.\n'));
  }

  if (agent.length > 0) {
    const noMd = agent.filter((a) => !a.markdown && !a.error);
    const noArticle = agent.filter((a) => !a.hasArticle && !a.error);
    const noFaq = agent.filter((a) => !a.hasFaq && !a.error);
    const failed = agent.filter((a) => a.error);
    console.log(chalk.cyan.bold('Agent readiness (per page — is-agentic only scores the domain)'));
    const line = (label: string, rows: AgentReadiness[]) =>
      console.log(
        rows.length === 0
          ? `  ${chalk.green('✓')} ${label}: all ${agent.length - failed.length} pages`
          : `  ${chalk.red('✗')} ${label}: ${rows.length} missing — ${rows.slice(0, 3).map((r) => r.slug).join(', ')}${rows.length > 3 ? ' …' : ''}`,
      );
    line('serves text/markdown', noMd);
    line('Article/BlogPosting JSON-LD', noArticle);
    line('FAQPage JSON-LD', noFaq);
    if (failed.length > 0) console.log(chalk.dim(`  ${failed.length} page(s) could not be fetched`));
    console.log('');
  }

  // Snapshot so the next run can show movement.
  const dir = resolve(getSiteDir(siteId), 'indexation-snapshots');
  mkdirSync(dir, { recursive: true });
  const path = resolve(dir, `${fmtDate(gscDataEnd())}.json`);
  writeFileSync(path, JSON.stringify({ checkedAt: new Date().toISOString(), summary, statuses, agent }, null, 2) + '\n');
  console.log(chalk.dim(`Snapshot: ${path}`));

  if (summary.earningNothing.length > 0 || summary.lostGround.length > 0) {
    console.log(chalk.yellow('\nFix the never-discovered pages first — internal links from indexed pages, then request indexing in Search Console.'));
  }
  console.log('');
}

main().catch((err) => {
  console.error(chalk.red(err?.stack ?? err));
  process.exit(1);
});
