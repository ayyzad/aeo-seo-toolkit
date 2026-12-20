import chalk from 'chalk';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { exaSearch, isExaConfigured } from '../lib/exa.js';
import { scrapePage } from '../lib/firecrawl.js';
import { loadOntologyMaps, type OntologyMaps } from '../../ontology/maps.js';
import { getSiteDir } from '../sites/registry.js';
import type {
  CompetitorContentConfig,
  CompetitorContentSnapshot,
  CompetitorPage,
} from './types.js';

const DEFAULTS: CompetitorContentConfig = {
  maxResultsPerQuery: 6,
  firecrawlFallback: false,
  maxFirecrawlPages: 5,
  recentDays: 0,
  queries: [],
  competitors: [],
  excludeDomains: ['youtube.com', 'reddit.com', 'tiktok.com', 'instagram.com'],
};

export function loadCompetitorContentConfig(siteId: string): CompetitorContentConfig {
  const path = resolve(getSiteDir(siteId), 'competitor-content.json');
  if (!existsSync(path)) return { ...DEFAULTS };
  return { ...DEFAULTS, ...JSON.parse(readFileSync(path, 'utf-8')) };
}

function hostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function isExcluded(domain: string, exclude: string[]): boolean {
  return exclude.some((e) => domain === e || domain.endsWith(`.${e}`));
}

function matchCompetitor(
  domain: string,
  title: string,
  competitors: CompetitorContentConfig['competitors'],
): string | undefined {
  for (const c of competitors) {
    if (c.domains?.some((d) => domain === d || domain.endsWith(`.${d}`))) {
      return c.name;
    }
  }
  const lower = title.toLowerCase();
  for (const c of competitors) {
    if (lower.includes(c.name.toLowerCase())) return c.name;
  }
  return undefined;
}

/** Which of the site's ontology themes a page's text matches, and how long it is. */
export function analyzeText(text: string, maps?: Pick<OntologyMaps, 'themeRegex'>): CompetitorPage['signals'] {
  const wordCount = text.split(/\s+/).filter(Boolean).length;
  const themes = (maps?.themeRegex ?? []).filter((t) => t.re.test(text)).map((t) => t.code);
  return { themes, wordCount };
}

/**
 * Heuristic differentiation angles from which themes the pages cover: a theme most pages skip is
 * a gap to own; one several pages already cover is table stakes. Labels come from the site's
 * ontology themes.
 */
export function deriveAngles(pages: CompetitorPage[], maps?: Pick<OntologyMaps, 'themes'>): string[] {
  const angles: string[] = [];
  const withContent = pages.filter((p) => p.hasContent);

  for (const theme of maps?.themes ?? []) {
    const covering = withContent.filter((p) => p.signals.themes?.includes(theme.code)).length;
    if (withContent.length >= 3 && covering <= withContent.length * 0.3) {
      angles.push(`"${theme.label}" is under-covered (${covering} of ${withContent.length} pages): a gap your content can own.`);
    } else if (covering >= 2 && covering >= withContent.length * 0.6) {
      angles.push(`"${theme.label}" is covered by ${covering} of ${withContent.length} pages: table stakes, so lead with what is different about it.`);
    }
  }

  // Competitor-owned vs third-party narrative
  const owned = pages.filter((p) => p.competitor && p.domain.includes(
    (p.competitor.split(' ')[0] || '').toLowerCase(),
  ) || (p.competitor && matchDomainOwned(p)));
  if (pages.length >= 5) {
    const thirdParty = pages.filter((p) => !p.competitor).length;
    if (thirdParty >= pages.length * 0.5) {
      angles.push('Much ranking narrative is third-party roundups — target those publishers and comparison SERPs, not only competitor homepages.');
    }
  }
  void owned;

  if (angles.length === 0) {
    angles.push('Expand queries or enable recentDays filter; no strong heuristic angles yet.');
  }
  return angles;
}

function matchDomainOwned(p: CompetitorPage): boolean {
  return !!p.competitor;
}

/**
 * Expand config into Exa queries: explicit queries + per-competitor content probes.
 */
export function buildExaQueries(config: CompetitorContentConfig): string[] {
  const q = [...config.queries];
  for (const c of config.competitors.slice(0, 6)) {
    q.push(`${c.name} features and how it works`);
    q.push(`${c.name} blog OR help center OR product update`);
  }
  // Dedupe
  return [...new Set(q.map((s) => s.trim()).filter(Boolean))];
}

export async function scanCompetitorContent(opts: {
  siteId: string;
  /** Skip Firecrawl even if config.firecrawlFallback is true */
  skipFirecrawl?: boolean;
  /** Only run queries that include these competitor names (substring) */
  competitorFilter?: string;
  verbose?: boolean;
  /** Bypass Exa/Firecrawl intel-cache */
  force?: boolean;
}): Promise<CompetitorContentSnapshot> {
  if (!isExaConfigured()) {
    throw new Error('FIRECRAWL_API_KEY not set — competitor content discovery uses Firecrawl search');
  }

  const config = loadCompetitorContentConfig(opts.siteId);
  const maps = loadOntologyMaps(opts.siteId);
  let queries = buildExaQueries(config);
  if (opts.competitorFilter) {
    const f = opts.competitorFilter.toLowerCase();
    queries = queries.filter((q) => q.toLowerCase().includes(f));
  }

  const discovered: CompetitorPage[] = [];
  const seenUrls = new Set<string>();
  const allCompetitorDomains = config.competitors.flatMap((c) => c.domains || []);

  for (const query of queries) {
    if (opts.verbose) console.log(chalk.dim(`  Exa: ${query}`));

    // Two passes: open web (category narrative) + domain-restricted (owned content)
    const passes: Array<{ includeDomains?: string[]; label: string }> = [
      { label: 'web' },
    ];
    if (allCompetitorDomains.length) {
      passes.push({ includeDomains: allCompetitorDomains, label: 'owned' });
    }

    for (const pass of passes) {
      try {
        const hits = await exaSearch(query, {
          numResults: config.maxResultsPerQuery,
          includeDomains: pass.includeDomains,
          excludeDomains: config.excludeDomains,
          recentDays: config.recentDays > 0 ? config.recentDays : undefined,
          maxCharacters: 4500,
          force: opts.force,
          verbose: opts.verbose,
        });

        for (const hit of hits) {
          const domain = hostname(hit.url);
          if (!domain || isExcluded(domain, config.excludeDomains)) continue;
          if (seenUrls.has(hit.url)) continue;
          seenUrls.add(hit.url);

          const text = hit.text || '';
          const competitor = matchCompetitor(domain, hit.title, config.competitors);
          const signals = analyzeText(text || `${hit.title} ${hit.text || ''}`, maps);

          discovered.push({
            url: hit.url,
            domain,
            title: hit.title,
            snippet: text ? text.slice(0, 280).replace(/\s+/g, ' ') : undefined,
            query: `${query} [${pass.label}]`,
            competitor,
            publishedDate: hit.publishedDate,
            markdown: text || undefined,
            hasContent: !!text,
            contentSource: text ? 'exa' : undefined,
            signals,
          });
        }
      } catch (err: any) {
        if (opts.verbose) {
          console.log(chalk.yellow(`    Web search failed (${pass.label}): ${err.message?.slice(0, 100)}`));
        }
      }
    }
  }

  // Optional Firecrawl only for hits missing body text
  let firecrawlUsed = 0;
  if (config.firecrawlFallback && !opts.skipFirecrawl) {
    for (const page of discovered) {
      if (page.hasContent) continue;
      if (firecrawlUsed >= config.maxFirecrawlPages) break;
      if (opts.verbose) console.log(chalk.dim(`  Firecrawl fallback: ${page.url}`));
      const scraped = await scrapePage(page.url, {
        force: opts.force,
        verbose: opts.verbose,
      });
      if (scraped?.markdown) {
        page.markdown = scraped.markdown.slice(0, 6000);
        page.title = scraped.title || page.title;
        page.hasContent = true;
        page.contentSource = 'firecrawl';
        page.signals = analyzeText(page.markdown, maps);
        page.snippet = page.markdown.slice(0, 280).replace(/\s+/g, ' ');
        firecrawlUsed++;
      }
    }
  }

  discovered.sort((a, b) => {
    // Competitor-owned + has content first
    const score = (p: CompetitorPage) =>
      (p.competitor ? 2 : 0) + (p.hasContent ? 1 : 0) + (p.signals.wordCount > 200 ? 1 : 0);
    return score(b) - score(a);
  });

  const byDomain: Record<string, number> = {};
  const byCompetitor: Record<string, number> = {};
  for (const p of discovered) {
    byDomain[p.domain] = (byDomain[p.domain] ?? 0) + 1;
    if (p.competitor) {
      byCompetitor[p.competitor] = (byCompetitor[p.competitor] ?? 0) + 1;
    }
  }

  return {
    meta: {
      siteId: opts.siteId,
      generatedAt: new Date().toISOString(),
      source: firecrawlUsed > 0 ? 'exa+firecrawl' : 'exa',
      schemaVersion: 2,
      queriesRun: queries.length,
      pagesDiscovered: discovered.length,
      pagesWithContent: discovered.filter((p) => p.hasContent).length,
    },
    pages: discovered,
    byDomain,
    byCompetitor,
    angles: deriveAngles(discovered, maps),
  };
}

export function writeCompetitorContentSnapshot(
  snapshot: CompetitorContentSnapshot,
  cwd = process.cwd(),
  opts: { promote?: boolean } = {},
): string {
  const dir = resolve(cwd, 'sites', snapshot.meta.siteId, 'competitor-content-snapshots');
  mkdirSync(dir, { recursive: true });
  const day = snapshot.meta.generatedAt.slice(0, 10);
  const file = join(dir, `${day}.json`);
  const json = JSON.stringify(snapshot, null, 2) + '\n';
  writeFileSync(file, json);
  // `latest.json` is the only seed the ontology reads: a filtered (--account,
  // --platform, --domain …) or failed run must not replace a complete one.
  if (opts.promote ?? true) writeFileSync(join(dir, 'latest.json'), json);
  else console.log(`  latest.json left unchanged (partial or failed run) — this run is in ${file}`);
  return file;
}
