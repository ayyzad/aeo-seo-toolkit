/**
 * Page Meta Audit — title/description proposals for pages OUTSIDE /blog/.
 *
 * `optimize-meta` only knows about posts in the content store, so product and
 * marketing pages (home, pricing, product pages) are easy to overlook even
 * though they often carry a large share of impressions.
 *
 * These pages are code in your site's repo, not content-store documents, so
 * this command proposes and reports and never writes. Apply the accepted ones
 * by editing the page's `metadata` export.
 *
 * Usage:
 *   npm run page-meta                     # audit non-blog pages with impressions
 *   npm run page-meta -- --min-impressions 50
 *   npm run page-meta -- --dry-run        # list candidates, no Claude calls
 *   npm run page-meta -- --json
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { requireGscSiteUrl } from '../../shared/sites/analytics.js';
import { getPageTotals, querySearchAnalytics } from '../../shared/lib/gsc.js';
import { askClaudeJson } from '../../shared/lib/anthropic.js';
import { mapLimit } from '../../shared/lib/concurrency.js';
import { fmtDate, lookbackWindow } from '../dates.js';
import { pageMatchRegex } from '../../shared/seo/ids.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    days: { type: 'string' },
    'min-impressions': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    limit: { type: 'string' },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const days = parseInt(String(args.days ?? '28'), 10);
const minImpressions = parseInt(String(args['min-impressions'] ?? '30'), 10);
const dryRun = Boolean(args['dry-run']);
const asJson = Boolean(args.json);
const limit = parseInt(String(args.limit ?? '10'), 10);

interface PageCandidate {
  path: string;
  url: string;
  impressions: number;
  clicks: number;
  ctr: number;
  position: number;
  title: string;
  description: string;
  topQueries: Array<{ query: string; impressions: number; position: number }>;
}

interface Proposal {
  verdict: 'rewrite' | 'keep';
  newTitle: string | null;
  newDescription: string | null;
  reasoning: string;
}

function extractTag(html: string, re: RegExp): string {
  const m = html.match(re);
  return (m?.[1] ?? '').replace(/\s+/g, ' ').trim();
}

async function fetchMeta(url: string): Promise<{ title: string; description: string }> {
  try {
    const html = await (await fetch(url)).text();
    return {
      title: extractTag(html, /<title[^>]*>([\s\S]*?)<\/title>/i),
      description:
        extractTag(html, /<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i) ||
        extractTag(html, /<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i),
    };
  } catch {
    return { title: '', description: '' };
  }
}

async function propose(page: PageCandidate, siteName: string, about: string): Promise<Proposal> {
  // The site's own one-line description, not a fixed product category: this
  // runs for every configured site.
  const system = `You write SERP titles and meta descriptions for ${siteName}. What the site is: ${about}
Judge whether the current title and description match what the searcher who produced these queries actually wants.
Rules:
- Title <= 60 characters, description 120-155 characters.
- Lead with the job the searcher is doing, not the brand name.
- No invented claims, no dollar figures, no promotional superlatives.
- If the current pair already matches intent, say so — "keep" is a valid, common answer.
Respond with JSON only: { "verdict": "rewrite" | "keep", "newTitle": string | null, "newDescription": string | null, "reasoning": string }`;

  const user = `Page: ${page.url}
Current title: ${page.title || '(none)'}
Current description: ${page.description || '(none)'}

Search Console, last ${days} days:
  ${page.impressions} impressions, ${page.clicks} clicks, ${(page.ctr * 100).toFixed(2)}% CTR, average position ${page.position.toFixed(1)}

Queries bringing this page up:
${page.topQueries.map((q) => `  - "${q.query}" (${q.impressions} imp, pos ${q.position.toFixed(1)})`).join('\n') || '  (queries anonymised by Google)'}`;

  return askClaudeJson<Proposal>(system, user, { maxTokens: 900, temperature: 0.4 });
}

async function main() {
  const site = getSite(siteId);
  const gscSiteUrl = requireGscSiteUrl(site);

  const { startDate, endDate } = lookbackWindow(days);
  const totals = await getPageTotals(gscSiteUrl, fmtDate(startDate), fmtDate(endDate), {
    blogOnly: false,
    minImpressions,
  });

  // Everything the blog tooling cannot see: product pages, /faq, /token, and the
  // blog index itself. Individual posts are optimize-meta's job.
  const nonBlog = totals
    .filter((p) => !p.path.startsWith('/blog/'))
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, limit);

  if (!asJson) {
    console.log(chalk.bold(`\n=== Page Meta Audit — ${site.displayName} ===`));
    console.log(chalk.dim(`Non-blog pages · ${fmtDate(startDate)} → ${fmtDate(endDate)} · >= ${minImpressions} impressions\n`));
  }

  if (nonBlog.length === 0) {
    console.log(chalk.yellow('No non-blog pages above the impression floor.'));
    return;
  }

  const candidates: PageCandidate[] = await mapLimit(nonBlog, 4, async (p) => {
    const url = `https://${site.domain}${p.path}`;
    const meta = await fetchMeta(url);
    let topQueries: PageCandidate['topQueries'] = [];
    try {
      const rows = await querySearchAnalytics({
        siteUrl: gscSiteUrl,
        startDate: fmtDate(startDate),
        endDate: fmtDate(endDate),
        dimensions: ['query'],
        pageRegex: pageMatchRegex(p.path, site.domain),
        rowLimit: 10,
      });
      topQueries = rows
        .sort((a, b) => b.impressions - a.impressions)
        .slice(0, 6)
        .map((r) => ({ query: r.keys[0], impressions: r.impressions, position: r.position }));
    } catch {
      /* queries are optional context */
    }
    return { path: p.path, url, impressions: p.impressions, clicks: p.clicks, ctr: p.ctr, position: p.position, ...meta, topQueries };
  });

  if (dryRun) {
    console.log(chalk.cyan.bold('Candidates (no Claude calls):\n'));
    for (const c of candidates) {
      console.log(
        `  ${String(c.impressions).padStart(5)} imp ${String(c.clicks).padStart(4)} clk ${(c.ctr * 100).toFixed(1).padStart(5)}% pos ${c.position.toFixed(1).padStart(5)}  ${c.path}`,
      );
      console.log(chalk.dim(`        title: ${c.title || '(none)'}`));
    }
    console.log(chalk.dim(`\n  ${candidates.length} page(s) — re-run without --dry-run to propose rewrites.\n`));
    return;
  }

  const proposals = await mapLimit(candidates, 3, async (c) => ({ page: c, proposal: await propose(c, site.displayName, site.about) }));
  const rewrites = proposals.filter((p) => p.proposal.verdict === 'rewrite');

  if (asJson) {
    console.log(JSON.stringify({ site: siteId, window: { start: fmtDate(startDate), end: fmtDate(endDate) }, proposals }, null, 2));
    return;
  }

  for (const { page, proposal } of proposals) {
    const header = `${page.path}  ${chalk.dim(`${page.impressions} imp · ${page.clicks} clk · ${(page.ctr * 100).toFixed(2)}% CTR · pos ${page.position.toFixed(1)}`)}`;
    if (proposal.verdict === 'keep') {
      console.log(`${chalk.green('keep   ')} ${header}`);
      continue;
    }
    console.log(`${chalk.yellow('rewrite')} ${header}`);
    if (proposal.newTitle) {
      console.log(`  title now:  ${chalk.dim(page.title || '(none)')}`);
      console.log(`  title new:  ${chalk.cyan(proposal.newTitle)} ${chalk.dim(`(${proposal.newTitle.length} chars)`)}`);
    }
    if (proposal.newDescription) {
      console.log(`  desc now:   ${chalk.dim(page.description || '(none)')}`);
      console.log(`  desc new:   ${chalk.cyan(proposal.newDescription)} ${chalk.dim(`(${proposal.newDescription.length} chars)`)}`);
    }
    console.log(chalk.dim(`  why: ${proposal.reasoning}`));
    console.log('');
  }

  // These pages live in the landing repo, so the deliverable is a report someone
  // applies there — this command never writes to another repo.
  const dir = resolve(getSiteDir(siteId), 'research');
  mkdirSync(dir, { recursive: true });
  const path = resolve(dir, 'page-meta-proposals.md');
  const md = [
    `# Non-blog page meta proposals — ${fmtDate(endDate)}`,
    '',
    `Window: ${fmtDate(startDate)} → ${fmtDate(endDate)} · ${proposals.length} pages audited · ${rewrites.length} rewrites proposed.`,
    '',
    'These pages are Next.js routes in the landing repo. Apply an accepted proposal by editing that route\'s',
    '`metadata` export; nothing here writes to the landing repo.',
    '',
    ...rewrites.flatMap(({ page, proposal }) => [
      `## ${page.path}`,
      '',
      `${page.impressions} impressions · ${page.clicks} clicks · ${(page.ctr * 100).toFixed(2)}% CTR · position ${page.position.toFixed(1)}`,
      '',
      `**Top queries:** ${page.topQueries.map((q) => `${q.query} (${q.impressions})`).join(', ') || 'anonymised by Google'}`,
      '',
      '| | Current | Proposed |',
      '|---|---|---|',
      `| Title | ${page.title || '(none)'} | ${proposal.newTitle ?? '(unchanged)'} |`,
      `| Description | ${page.description || '(none)'} | ${proposal.newDescription ?? '(unchanged)'} |`,
      '',
      `${proposal.reasoning}`,
      '',
    ]),
  ].join('\n');
  writeFileSync(path, md + '\n');

  console.log(chalk.bold('--- Summary ---'));
  console.log(`  ${proposals.length} page(s) audited · ${rewrites.length} rewrite(s) proposed`);
  console.log(chalk.dim(`  Report: ${path}`));
  console.log(chalk.dim('  Apply by editing the route\'s metadata export in the landing repo.\n'));
}

main().catch((err) => {
  console.error(chalk.red(err?.stack ?? err));
  process.exit(1);
});
