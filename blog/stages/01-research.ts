import chalk from 'chalk';
import {
  getCachedSerp,
  setCachedSerp,
  getCachedScrape,
  setCachedScrape,
  updateArticle,
} from '../../shared/db.js';
import { searchGoogle, searchGoogleNews } from '../../shared/lib/serper.js';
import { scrapePage } from '../../shared/lib/scraper.js';
import { exaSearchFacts, isExaConfigured } from '../../shared/lib/exa.js';
import type { StageContext, ResearchData, ScrapedPage, SupplementarySearch } from '../../shared/pipeline/types.js';
import { planResearchQuery, isScrapeCandidate } from '../lib/research-query.js';

export async function runResearch(ctx: StageContext): Promise<void> {
  const { run, options } = ctx;
  const siteId = run.site;

  // Web search with the keywords/question; Google News only for brand/topic-only runs.
  const plan = planResearchQuery(run, `best ${ctx.site.displayName}`);
  const query = plan.query;
  const hasNewsFields = plan.news;

  // Check SERP cache (news/web results share the query string → namespace news)
  const serpVariant = hasNewsFields ? 'news' : undefined;
  let serpData = getCachedSerp(siteId, query, serpVariant);
  if (!serpData) {
    if (options.verbose) {
      console.log(chalk.dim(`    Searching: "${query}"`));
    }
    serpData = hasNewsFields
      ? await searchGoogleNews(query)
      : await searchGoogle(query);
    setCachedSerp(siteId, query, serpData, serpVariant);
  } else if (options.verbose) {
    console.log(chalk.dim(`    Using cached SERP for: "${query}"`));
  }

  // Scrape top 5 competitor pages — skipping our own site and UGC/social hosts,
  // which carry no citable facts and would otherwise take the slots.
  const urlsToScrape = serpData.organic
    .map((r: any) => r.url as string)
    .filter((u: string) => isScrapeCandidate(u, [ctx.site.domain]))
    .slice(0, 5);

  const scrapedPages: ScrapedPage[] = [];
  for (const url of urlsToScrape) {
    // Check scrape cache
    const cached = getCachedScrape(siteId, url);
    if (cached) {
      scrapedPages.push(cached);
      continue;
    }

    const page = await scrapePage(url);
    if (page) {
      setCachedScrape(siteId, url, page);
      scrapedPages.push(page);
    }
  }

  // Exa boost: fetch data-rich pages via semantic search
  if (isExaConfigured()) {
    const paaQuestions = serpData.peopleAlsoAsk?.slice(0, 2) ?? [];
    const exaQuery = paaQuestions.length > 0
      ? `${query} ${paaQuestions.join(' ')}`
      : `${query} statistics data findings`;
    if (options.verbose) {
      const source = paaQuestions.length > 0 ? 'PAA-informed' : 'fallback';
      console.log(chalk.dim(`    Web search (${source}): "${exaQuery}"`));
    }
    const exaPages = await exaSearchFacts(exaQuery, 3);
    for (const page of exaPages) {
      setCachedScrape(siteId, page.url, page);
      scrapedPages.push(page);
    }
    if (options.verbose && exaPages.length > 0) {
      console.log(chalk.dim(`    Web search boost: +${exaPages.length} pages`));
    }
  }

  // AEO source scraping removed — monitor now handles cited source scraping

  // Supplementary searches for braindump claims
  const article = ctx.article;
  const claims = article.claimsToVerify ?? [];
  const supplementarySearches: SupplementarySearch[] = [];

  for (const claim of claims.slice(0, 3)) {
    let claimSerp = getCachedSerp(siteId, claim);
    if (!claimSerp) {
      if (options.verbose) {
        console.log(chalk.dim(`    Verifying claim: "${claim}"`));
      }
      claimSerp = await searchGoogle(claim);
      setCachedSerp(siteId, claim, claimSerp);
    } else if (options.verbose) {
      console.log(chalk.dim(`    Using cached SERP for claim: "${claim}"`));
    }

    const claimUrls = claimSerp.organic.slice(0, 2).map((r: any) => r.url);
    const claimPages: ScrapedPage[] = [];
    for (const url of claimUrls) {
      const cached = getCachedScrape(siteId, url);
      if (cached) {
        claimPages.push(cached);
        continue;
      }
      const page = await scrapePage(url);
      if (page) {
        setCachedScrape(siteId, url, page);
        claimPages.push(page);
      }
    }

    supplementarySearches.push({ claim, serp: claimSerp, scrapedPages: claimPages });
  }

  const researchData: ResearchData = {
    serp: serpData,
    scrapedPages,
    query,
    ...(supplementarySearches.length > 0 && { supplementarySearches }),
  };

  updateArticle(siteId, run.id, {
    researchData,
    articleMarkdown: JSON.stringify(researchData), // backwards compat for retried old runs
  });
}
