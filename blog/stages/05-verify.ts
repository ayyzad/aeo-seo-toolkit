import chalk from 'chalk';
import { updateArticle, getArticle, getCachedSerp, setCachedSerp, getCachedScrape, setCachedScrape } from '../../shared/db.js';
import { findUncitedClaims, matchQuality, type UncitedClaim } from '../lib/claims.js';
import { applyLinkHygiene } from '../lib/link-hygiene.js';
import { isCitable } from '../lib/never-name.js';
import { proseOnly } from '../lib/link-insertions.js';
import { askClaude, askClaudeJson, HAIKU_MODEL, OPUS_MODEL } from '../../shared/lib/anthropic.js';
import { exaVerifyClaim, isExaConfigured } from '../../shared/lib/exa.js';
import { searchGoogle } from '../../shared/lib/serper.js';
import { scrapePage } from '../../shared/lib/scraper.js';
import type { StageContext, ResearchData, ScrapedPage, SerpResult, VerifyReport } from '../../shared/pipeline/types.js';
import { neverNameOf } from '../lib/never-name-list.js';

interface EntityMatch {
  claim: UncitedClaim;
  page: ScrapedPage;
  hitCount: number;
  totalEntities: number;
  supports: boolean;
}

const EXCLUDED_DOMAINS = [
  'reddit.com',
  'twitter.com',
  'x.com',
  'facebook.com',
  'quora.com',
  'tiktok.com',
  'youtube.com',
  'instagram.com',
  'pinterest.com',
  'linkedin.com',
];

export const INTERNAL_LINK_PATTERNS = [
  /^\[.*?\]\(\/blog\//,      // relative /blog/ links
  /^\[.*?\]\(\//,            // any relative link starting with /
];

/**
 * True if a sentence contains an internal link (navigation, not a citable claim): a relative
 * link, or an absolute one to `siteDomain` (e.g. 'brewline.example'; a leading `www.` is ignored).
 */
export function isInternalLink(sentence: string, siteDomain?: string): boolean {
  if (INTERNAL_LINK_PATTERNS.some((pattern) => pattern.test(sentence))) return true;
  const host = (siteDomain ?? '').trim().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  if (!host) return false;
  return new RegExp(`\\]\\(https?://(?:www\\.)?${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[/)#?]|$)`, 'i').test(sentence);
}

export async function runVerify(ctx: StageContext): Promise<void> {
  const { run, options, site } = ctx;
  const siteId = run.site;
  const article = getArticle(siteId, run.id);

  if (!article.articleMarkdown) {
    throw new Error('Cannot verify sources: no article markdown found');
  }

  const research = article.researchData;
  const kb = ctx.knowledgeBase ?? {};
  const knownBrands: string[] = [
    ...(kb.product?.name ? [String(kb.product.name)] : []),
    ...((kb.competitors ?? []) as Array<{ name?: string } | string>).map((c) => (typeof c === 'string' ? c : c?.name || '')),
  ].filter(Boolean);
  const report: VerifyReport = { claims: 0, cited: [], uncited: [], suspect: [] };

  // Step 1: Find uncited factual sentences using NLP (+ the site's own brand list)
  const uncitedRaw = findUncitedClaims(article.articleMarkdown, knownBrands);

  // Filter out claims from sentences adjacent to internal links
  // (internal links are navigation, not factual claims needing citation)
  const uncited = uncitedRaw.filter((claim) => !isInternalLink(claim.sentence, site.domain));

  report.claims = uncited.length;
  if (uncited.length === 0) {
    if (options.verbose) {
      console.log(chalk.dim('    No uncited claims found — article is fully sourced'));
    }
    updateArticle(siteId, run.id, { verifyReport: report });
    return;
  }

  if (options.verbose) {
    console.log(chalk.dim(`    Found ${uncited.length} uncited claim(s) with entities`));
  }

  // Step 2: Grep scraped pages for entity matches
  // Pages from a company the site does not name are never cited.
  const allPages = collectScrapedPages(research).filter((p) => isCitable(p.url, neverNameOf(site)));
  const matched: EntityMatch[] = [];
  const unmatched: UncitedClaim[] = [];

  for (const claim of uncited) {
    const best = findBestEntityMatch(claim, allPages);
    if (best && best.supports) {
      matched.push(best);
      if (options.verbose) {
        console.log(
          chalk.dim(
            `    Matched: "${claim.sentence.slice(0, 60)}..." → ${best.page.url} (${best.hitCount}/${best.totalEntities} entities)`,
          ),
        );
      }
    } else {
      unmatched.push(claim);
      if (options.verbose) {
        const bestHits = best ? `${best.hitCount}/${best.totalEntities}` : '0/0';
        console.log(chalk.dim(`    Skipped: "${claim.sentence.slice(0, 60)}..." — best match ${bestHits} entities`));
      }
    }
  }

  // Step 3: Insert links for matched claims via Claude
  let markdown = article.articleMarkdown;
  let insertedCount = 0;
  // Sentences that ended up with a citation. Whatever is left over goes to the
  // fact-check pass — an uncited claim is exactly the one no source supports.
  const citedSentences = new Set<string>();

  for (const match of matched) {
    const revised = await insertCitationLink(match.claim.sentence, match.page.url, match.page.title);
    if (revised && markdown.includes(match.claim.sentence)) {
      // Function form: a literal replacement string expands `$'`, `$&` etc.
      markdown = markdown.replace(match.claim.sentence, () => revised);
      citedSentences.add(match.claim.sentence);
      report.cited.push({ sentence: match.claim.sentence, url: match.page.url, via: 'research' });
      insertedCount++;
    }
  }

  // Step 4: Fallback for unmatched claims with strong entities (max 3)
  // Uses Exa semantic search when configured, falls back to Serper+Firecrawl
  const fallbackCandidates = unmatched
    .filter((c) => c.entities.length >= 2)
    .slice(0, 3);

  const useExa = isExaConfigured();

  for (const claim of fallbackCandidates) {
    if (useExa) {
      // Exa path: semantic search with the full claim sentence
      if (options.verbose) {
        console.log(chalk.dim(`    Exa verify: "${claim.sentence.slice(0, 60)}..."`));
      }

      const page = await exaVerifyClaim(claim.sentence);
      if (!page || !isCitable(page.url, neverNameOf(site))) continue;

      setCachedScrape(siteId, page.url, page);

      const q = matchQuality(claim, page.markdown);
      if (!q.supports) {
        if (options.verbose) {
          console.log(chalk.dim(`    Exa verify miss: names ${q.nameHits}/${claim.names.length}, quantities ${q.quantityHits}/${claim.quantities.length} for ${page.url}`));
        }
        continue;
      }

      if (options.verbose) {
        console.log(chalk.dim(`    Exa verify hit: "${claim.sentence.slice(0, 50)}..." → ${page.url}`));
      }

      const revised = await insertCitationLink(claim.sentence, page.url, page.title);
      if (revised && markdown.includes(claim.sentence)) {
        markdown = markdown.replace(claim.sentence, () => revised);
        citedSentences.add(claim.sentence);
        report.cited.push({ sentence: claim.sentence, url: page.url, via: 'exa' });
        insertedCount++;
      }
    } else {
      // SERP fallback: keyword search + scrape
      const query = claim.entities.slice(0, 3).join(' ');
      if (options.verbose) {
        console.log(chalk.dim(`    SERP fallback: "${query}"`));
      }

      let serpData = getCachedSerp(siteId, query);
      if (!serpData) {
        serpData = await searchGoogle(query);
        setCachedSerp(siteId, query, serpData);
      }

      // Pick first non-social result
      const result = serpData.organic.find((r: SerpResult) => {
        const domain = r.url.toLowerCase();
        return !EXCLUDED_DOMAINS.some((d) => domain.includes(d)) && isCitable(r.url, neverNameOf(site));
      });
      if (!result) continue;

      // Scrape and entity grep
      let page = getCachedScrape(siteId, result.url);
      if (!page) {
        page = await scrapePage(result.url);
        if (page) setCachedScrape(siteId, result.url, page);
      }
      if (!page) continue;

      const q = matchQuality(claim, page.markdown);
      if (!q.supports) {
        if (options.verbose) {
          console.log(chalk.dim(`    SERP fallback miss: names ${q.nameHits}/${claim.names.length}, quantities ${q.quantityHits}/${claim.quantities.length} for ${result.url}`));
        }
        continue;
      }

      if (options.verbose) {
        console.log(chalk.dim(`    SERP fallback hit: "${claim.sentence.slice(0, 50)}..." → ${result.url}`));
      }

      const revised = await insertCitationLink(claim.sentence, result.url, result.title);
      if (revised && markdown.includes(claim.sentence)) {
        markdown = markdown.replace(claim.sentence, () => revised);
        citedSentences.add(claim.sentence);
        report.cited.push({ sentence: claim.sentence, url: result.url, via: 'serp' });
        insertedCount++;
      }
    }
  }

  // Step 5: Fact-check whatever is still uncited.
  // Citation matching only ever asks "can I attach a source to this?" — a claim
  // no source supports simply fails to match and was previously dropped in
  // silence. That is the exact path a fabricated figure takes, so the leftovers
  // get judged on their merits instead.
  const stillUncited = uncited.filter((c) => !citedSentences.has(c.sentence));
  report.uncited = stillUncited.map((c) => c.sentence);
  if (stillUncited.length > 0) {
    const check = await factCheckUncited(stillUncited.map((c) => c.sentence));
    report.suspect = check.suspect;
    if (check.error) {
      // A failed fact-check used to look exactly like a clean one. Say so, loudly.
      report.factCheckError = check.error;
      console.log(chalk.red(`\n    Fact-check FAILED (${check.error}) — ${stillUncited.length} uncited claim(s) are unreviewed; read 05-verify.md before publishing.\n`));
    } else if (check.suspect.length > 0) {
      console.log(chalk.yellow(`\n    ${check.suspect.length} uncited claim(s) flagged for review:`));
      for (const s of check.suspect) {
        console.log(chalk.yellow(`      [${s.severity}] ${s.claim}`));
        console.log(chalk.dim(`        ${s.reason}`));
      }
      console.log('');
    } else if (options.verbose) {
      console.log(chalk.dim(`    Fact-check: ${stillUncited.length} uncited claim(s), none suspicious`));
    }
  }

  // Persist what happened so the export and a reviewer can see it after the terminal scrolls.
  updateArticle(siteId, run.id, { verifyReport: report });

  if (insertedCount > 0) {
    // Citations can reuse a source the article already links, so re-apply the cap.
    updateArticle(siteId, run.id, { articleMarkdown: applyLinkHygiene(markdown) });
  }

  if (options.verbose) {
    console.log(chalk.dim(`    Inserted ${insertedCount} verified source link(s)`));
  }
}

/** Collect all scraped pages from research data (primary + supplementary). */
function collectScrapedPages(research: ResearchData | null): ScrapedPage[] {
  if (!research) return [];
  const pages = [...research.scrapedPages];
  if (research.supplementarySearches) {
    for (const s of research.supplementarySearches) {
      pages.push(...s.scrapedPages);
    }
  }
  return pages;
}

/** The scraped page that best supports a claim (a name AND a quantity must appear). */
function findBestEntityMatch(claim: UncitedClaim, pages: ScrapedPage[]): EntityMatch | null {
  let best: EntityMatch | null = null;

  for (const page of pages) {
    const q = matchQuality(claim, page.markdown);
    const hitCount = q.nameHits + q.quantityHits;
    const candidate: EntityMatch = { claim, page, hitCount, totalEntities: claim.entities.length, supports: q.supports };
    if (!best || (candidate.supports && !best.supports) || (candidate.supports === best.supports && hitCount > best.hitCount)) {
      best = candidate;
    }
  }

  return best;
}

/**
 * Use Claude to rewrite a single sentence with a markdown hyperlink.
 * Returns the revised sentence, or null if insertion failed.
 */
interface SuspectClaim {
  claim: string;
  severity: 'high' | 'medium';
  reason: string;
}

/**
 * Judge uncited claims on plausibility rather than trying to source them.
 *
 * Runs on the strongest model available: this is the one step in the pipeline
 * where a wrong answer ships a fabricated statistic, and it sees only a handful
 * of sentences per article, so the cost is negligible.
 */
export async function factCheckUncited(sentences: string[]): Promise<{ suspect: SuspectClaim[]; error?: string }> {
  const systemPrompt = `You are a fact-checker reviewing claims from a draft article. None of these claims carry a citation.

For each claim, decide whether it is likely to be accurate. Flag a claim when it:
- states a specific market size, dollar figure, or percentage that sounds recalled-but-wrong
- attaches a real-sounding number to the wrong subject (e.g. quoting an annual profit figure as an industry's total value)
- cites a study, survey, or authority without enough detail to identify it
- states a contested or forward-looking projection as established fact

Do NOT flag: common knowledge, clearly-signposted opinion, claims about the publisher's own product, or round numbers used illustratively.

Severity is "high" when the claim is a specific checkable figure a reader could disprove, "medium" when it is vague or overstated but not obviously false.

Output ONLY valid JSON: {"suspect": [{"claim": "<the sentence, verbatim>", "severity": "high"|"medium", "reason": "<one sentence>"}]}
Return {"suspect": []} if every claim looks defensible.`;

  const userPrompt = sentences.map((s, i) => `${i + 1}. ${s}`).join('\n\n');

  try {
    const result = await askClaudeJson<{ suspect?: SuspectClaim[] }>(systemPrompt, userPrompt, {
      maxTokens: 2048,
      model: OPUS_MODEL,
    });
    return { suspect: Array.isArray(result?.suspect) ? result.suspect : [] };
  } catch (err: any) {
    // A failed fact-check must not fail the pipeline stage — but it must not
    // pass as a clean one either; the caller records and surfaces the error.
    return { suspect: [], error: String(err?.message ?? err).slice(0, 200) };
  }
}

async function insertCitationLink(
  sentence: string,
  sourceUrl: string,
  sourceTitle: string,
): Promise<string | null> {
  const systemPrompt = `You are a copy editor. Rewrite the following sentence to include a single markdown hyperlink [anchor text](url) that cites the source naturally.

Rules:
- Use 2-5 words of existing text as anchor text — do NOT add "(Source)" or "according to"
- Keep every word and punctuation mark of the sentence exactly as written — only add the link markup around existing words
- Output ONLY the revised sentence — no quotes, no explanation, no preamble`;

  const userPrompt = `Sentence: ${sentence}
Source URL: ${sourceUrl}
Source Title: ${sourceTitle}`;

  try {
    const revised = await askClaude(systemPrompt, userPrompt, {
      maxTokens: 512,
      temperature: 0.1,
      model: HAIKU_MODEL,
    });
    const trimmed = revised.trim();
    // The body is the editor's: the citation may wrap existing words in a link,
    // never change them. Anything else is rejected and the claim stays uncited.
    if (!trimmed.includes('](') || proseOnly(trimmed) !== proseOnly(sentence)) return null;
    return trimmed;
  } catch {
    return null;
  }
}
