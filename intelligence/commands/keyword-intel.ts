#!/usr/bin/env tsx
/**
 * Keyword / competitor organic intel via DataForSEO Labs (manual weekly tool).
 *
 * 1) Pull domain overview + ranked keywords for your site + brand-map competitors
 * 2) Filter to category-relevant terms (your category's own words, not off-topic spam)
 * 3) Write keyword-intel-snapshots/latest.json
 *
 * Intelligence synthesis: after this runs, `npm run intelligence` loads the snapshot
 * as a seed, ingests keywords into the ontology graph, and emits `keyword-gap`
 * decisions (and boosts related SEO/community decisions with volume evidence).
 *
 * Usage:
 *   npm run keyword-intel
 *   npm run keyword-intel -- --domain fetch.com
 *   npm run keyword-intel -- --url https://brewline.example/blog/best-home-espresso-machines
 *   npm run keyword-intel -- --domain brewline.example --path /blog --scope subfolder
 *   npm run keyword-intel -- --limit 30
 *   npm run keyword-intel -- --force
 *   npm run keyword-intel -- --dry-run
 */

import chalk from 'chalk';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  getDomainCompetitors,
  getDomainRankOverview,
  getRankedKeywords,
  isDataForSeoConfigured,
  parseResearchTarget,
  probeDataForSeo,
  type ResearchScope,
} from '../../shared/lib/dataforseo.js';
import { filterCategoryKeywords, categoryRegexForLabs, loadKeywordFilter } from '../../shared/keyword-intel/filter.js';
import type {
  DomainKeywordReport,
  KeywordIntelSnapshot,
} from '../../shared/keyword-intel/types.js';
import { getSiteDir } from '../../shared/sites/registry.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    domain: { type: 'string' },
    url: { type: 'string' },
    path: { type: 'string' },
    scope: { type: 'string' },
    /** Max category-relevant keywords kept per domain (after filter) */
    limit: { type: 'string', default: '40' },
    /** Raw Labs pull size before filter (default 150) */
    'raw-limit': { type: 'string', default: '300' },
    /** Stop pulling new domains once fresh (non-cached) spend passes this many USD. */
    'max-cost': { type: 'string', default: '2' },
    'competitors-of': { type: 'string' },
    force: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    verbose: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const singleDomain = args.domain as string | undefined;
const singleUrl = args.url as string | undefined;
const pathArg = args.path as string | undefined;
const scopeArg = args.scope as ResearchScope | undefined;
function researchFor(domain: string) {
  if (singleUrl) return parseResearchTarget({ url: singleUrl, path: pathArg, scope: scopeArg });
  if (pathArg || scopeArg) return parseResearchTarget({ domain, path: pathArg, scope: scopeArg });
  return undefined;
}
const competitorsOf = args['competitors-of'] as string | undefined;
const limit = parseInt(String(args.limit ?? '40'), 10);
const rawLimit = parseInt(String(args['raw-limit'] ?? '300'), 10);
const maxCost = parseFloat(String(args['max-cost'] ?? '2'));
const force = Boolean(args.force);
const dryRun = Boolean(args['dry-run']);
const verbose = Boolean(args.verbose);

interface BrandDomain {
  name: string;
  domain: string;
  role: 'own' | 'competitor';
}

function loadBrandDomains(site: string): BrandDomain[] {
  const path = resolve(getSiteDir(site), 'ontology/maps/brands.json');
  if (!existsSync(path)) return [];
  const raw = JSON.parse(readFileSync(path, 'utf-8')) as {
    brands: Array<{ name: string; role: string; domains?: string[] }>;
  };
  const out: BrandDomain[] = [];
  for (const b of raw.brands || []) {
    const domain = b.domains?.[0];
    if (!domain) continue;
    out.push({
      name: b.name,
      domain,
      role: b.role === 'own' ? 'own' : 'competitor',
    });
  }
  return out;
}

async function main() {
  console.log(chalk.bold(`\n=== Keyword Intel (DataForSEO Labs) — ${siteId} ===\n`));
  console.log(
    chalk.dim(
      'Weekly manual tool → writes keyword-intel-snapshots/ → feed into `npm run intelligence`\n',
    ),
  );

  if (!isDataForSeoConfigured()) {
    console.error(chalk.red('DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD not set in .env\n'));
    process.exit(1);
  }

  try {
    const probe = await probeDataForSeo();
    console.log(
      chalk.dim(
        `  Account: ${probe.login || 'ok'}` +
          (probe.money != null ? ` · balance ~$${probe.money.toFixed(2)}` : ''),
      ),
    );
  } catch (err: any) {
    console.error(chalk.red(`Auth failed: ${err.message}\n`));
    process.exit(1);
  }

  const brands = loadBrandDomains(siteId);
  const keywordFilter = loadKeywordFilter(siteId);
  let targets: BrandDomain[] = brands;

  if (singleUrl) {
    const t = parseResearchTarget({ url: singleUrl, path: pathArg, scope: scopeArg });
    targets = [
      {
        name: t.hostname,
        domain: t.hostname,
        role: brands.find((b) => b.domain === t.hostname)?.role ?? 'own',
      },
    ];
  } else if (singleDomain) {
    const known = brands.find(
      (b) =>
        b.domain === singleDomain ||
        b.name.toLowerCase().includes(singleDomain.toLowerCase()),
    );
    targets = known
      ? [known]
      : [{ name: singleDomain, domain: singleDomain, role: 'competitor' }];
  }

  if (dryRun) {
    console.log(chalk.cyan('\nWould pull Labs data for:\n'));
    for (const t of targets) {
      console.log(`  ${t.role.padEnd(10)} ${t.name.padEnd(18)} ${t.domain}`);
    }
    if (pathArg || scopeArg || singleUrl) {
      const sample = researchFor(targets[0]?.domain ?? 'example.com');
      if (sample) console.log(chalk.dim(`  scope ${sample.scope}  path ${sample.path}`));
    }
    if (competitorsOf) {
      console.log(chalk.dim(`\n  + domain competitors of ${competitorsOf}`));
    }
    console.log(
      chalk.dim(
        `\n  Raw pull: ${rawLimit}/domain · keep ≤${limit} category-relevant after filter\n`,
      ),
    );
    return;
  }

  const reports: DomainKeywordReport[] = [];
  // Fresh spend only — cache hits used to be summed as if paid again.
  let totalCost = 0;

  for (const t of targets) {
    if (totalCost >= maxCost) {
      console.log(chalk.yellow(`\n  Spend cap reached ($${totalCost.toFixed(2)} ≥ --max-cost ${maxCost}); skipping ${t.name} and later domains`));
      break;
    }
    console.log(chalk.cyan(`\n${t.name} (${t.domain})`));
    try {
      let ovHit = false;
      const ov = await getDomainRankOverview(t.domain, { force, verbose: true, onCacheHit: () => (ovHit = true) });
      if (!ovHit) totalCost += ov.cost;
      if (ov.overview) {
        const o = ov.overview;
        console.log(
          chalk.dim(
            `  Organic est. traffic (ETV): ${o.organicEtv?.toFixed?.(0) ?? o.organicEtv ?? '—'} · keywords ~${o.organicCount ?? '—'}`,
          ),
        );
        console.log(
          chalk.dim(
            `  Positions 1 / 2–3 / 4–10: ${o.organicPos1 ?? 0} / ${o.organicPos2_3 ?? 0} / ${o.organicPos4_10 ?? 0}`,
          ),
        );
      } else {
        console.log(chalk.yellow('  No domain overview returned'));
      }

      // Request-side category regex so big domains return category rows, then
      // the local word-boundary filter on top.
      let kwHit = false;
      const kw = await getRankedKeywords(t.domain, {
        limit: rawLimit,
        keywordRegex: categoryRegexForLabs(keywordFilter),
        research: researchFor(t.domain),
        force,
        verbose: true,
        onCacheHit: () => (kwHit = true),
      });
      if (!kwHit) totalCost += kw.cost;
      const relevant = filterCategoryKeywords(kw.keywords, {
        limit,
        maxRankGroup: 50,
        minVolume: 10,
        filter: keywordFilter,
      });

      console.log(
        chalk.dim(
          `  Raw ${kw.keywords.length} → ${relevant.length} category-relevant · cost $${(ov.cost + kw.cost).toFixed(4)}`,
        ),
      );
      for (const k of relevant.slice(0, 8)) {
        console.log(
          `    #${String(k.rankGroup ?? '?').padStart(3)}  vol ${String(k.searchVolume ?? '—').padStart(6)}  kd ${String(k.difficulty ?? '—').padStart(3)}  ${k.keyword}`,
        );
      }
      if (relevant.length > 8) {
        console.log(chalk.dim(`    … +${relevant.length - 8} more in snapshot`));
      }
      if (relevant.length === 0) {
        console.log(
          chalk.yellow(
            '  (No category-relevant keywords in top raw pull — domain may be noisy brand collision)',
          ),
        );
      }

      reports.push({
        name: t.name,
        domain: t.domain,
        role: t.role,
        overview: ov.overview,
        keywords: kw.keywords,
        relevantKeywords: relevant,
        totalKeywordsInDb: kw.totalCount,
        costUsd: ov.cost + kw.cost,
      });
    } catch (err: any) {
      console.log(chalk.red(`  Failed: ${err.message?.slice(0, 160)}`));
    }
  }

  let competitorsBlock: KeywordIntelSnapshot['competitorsOf'];
  const gapTarget = competitorsOf || brands.find((b) => b.role === 'own')?.domain;
  if (gapTarget && !singleDomain && !singleUrl) {
    console.log(chalk.cyan(`\nOrganic competitors of ${gapTarget}`));
    try {
      let cHit = false;
      const c = await getDomainCompetitors(gapTarget, { limit: 15, force, verbose: true, onCacheHit: () => (cHit = true) });
      if (!cHit) totalCost += c.cost;
      competitorsBlock = { target: gapTarget, competitors: c.competitors, costUsd: c.cost };
      for (const row of c.competitors.slice(0, 12)) {
        console.log(
          `  ${row.domain.padEnd(28)} intersections ${String(row.intersections ?? '—').padStart(5)}  etv ${String(row.fullDomainMetricsOrganicEtv?.toFixed?.(0) ?? '—').padStart(8)}`,
        );
      }
    } catch (err: any) {
      console.log(chalk.red(`  Competitors failed: ${err.message?.slice(0, 160)}`));
    }
  }

  const snapshot: KeywordIntelSnapshot = {
    meta: {
      siteId,
      generatedAt: new Date().toISOString(),
      source: 'dataforseo',
      schemaVersion: 2,
      totalCostUsd: totalCost,
    },
    domains: reports,
    competitorsOf: competitorsBlock,
  };

  const dir = resolve(getSiteDir(siteId), 'keyword-intel-snapshots');
  mkdirSync(dir, { recursive: true });
  const day = snapshot.meta.generatedAt.slice(0, 10);
  const file = join(dir, `${day}.json`);
  const json = JSON.stringify(snapshot, null, 2) + '\n';
  writeFileSync(file, json);
  if (singleDomain || singleUrl) {
    console.log(chalk.yellow(`  latest.json left unchanged (scoped run) — this run is in ${file}`));
  } else {
    writeFileSync(join(dir, 'latest.json'), json);
  }

  console.log(chalk.bold(`\nSnapshot: ${file}`));
  console.log(
    chalk.dim(
      `  Domains: ${reports.length} · fresh spend ~$${totalCost.toFixed(4)} (cache hits not counted) · schema v2 (relevantKeywords)`,
    ),
  );
  console.log(
    chalk.cyan(
      '\nNext: npm run intelligence   # loads this snapshot → keyword-gap decisions\n',
    ),
  );
}

main().catch((err) => {
  console.error(chalk.red(err.message || err));
  process.exit(1);
});
