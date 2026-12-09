import chalk from 'chalk';
import nlp from 'compromise';
import { updateArticle, getArticle } from '../../shared/db.js';
import { askClaudeJson } from '../../shared/lib/anthropic.js';
import { formatBrandKitSection, formatKnowledgeSection } from '../../shared/lib/context.js';
import { getContentTypeConfig } from '../../shared/sites/registry.js';
import { getCluster } from '../../shared/lib/cluster-registry.js';
import { listQueue } from '../../shared/lib/queue.js';
import { neverNameRule } from '../lib/never-name.js';
import type { StageContext, ContentBrief, ResearchData, CitableFact, ScrapedPage } from '../../shared/pipeline/types.js';
import { neverNameOf } from '../lib/never-name-list.js';

/** Max citable facts drawn from any single source URL, so no one page dominates the fact bank. */
const MAX_FACTS_PER_SOURCE = 2;

export async function runBrief(ctx: StageContext): Promise<void> {
  const { run, options, site, brandKit, knowledgeBase } = ctx;
  const siteId = run.site;
  const article = getArticle(siteId, run.id);
  const typeConfig = getContentTypeConfig(site, run.type);

  // Get research data — prefer dedicated column, fall back to articleMarkdown for old runs
  let research: ResearchData | null = article.researchData;
  if (!research && article.articleMarkdown) {
    try {
      research = JSON.parse(article.articleMarkdown);
    } catch {
      // Not JSON — articleMarkdown already contains a written article
    }
  }

  let serpSummary: string;
  if (research) {
    serpSummary = `
## SERP Data
Top results for "${research.query}":
${research.serp.organic.map((r, i) => `${i + 1}. ${r.title} — ${r.snippet}`).join('\n')}

People Also Ask:
${research.serp.peopleAlsoAsk.map((q) => `- ${q}`).join('\n')}

Related Searches:
${research.serp.relatedSearches.map((s) => `- ${s}`).join('\n')}

## Competitor Content Summaries
${research.scrapedPages.map((p) => `### ${p.title}\n${p.markdown.slice(0, 1500)}`).join('\n\n')}
`;

    // Append supplementary research for verified claims
    if (research.supplementarySearches?.length) {
      serpSummary += `\n## Supplementary Research (Claim Verification)\n`;
      for (const s of research.supplementarySearches) {
        serpSummary += `### Claim: "${s.claim}"\n`;
        serpSummary += s.serp.organic.slice(0, 3).map((r, i) => `${i + 1}. ${r.title} — ${r.snippet}`).join('\n');
        if (s.scrapedPages.length) {
          serpSummary += '\n' + s.scrapedPages.map((p) => `Source: ${p.title}\n${p.markdown.slice(0, 800)}`).join('\n\n');
        }
        serpSummary += '\n\n';
      }
    }
  } else {
    serpSummary = 'No research data available — generate brief based on keywords and knowledge base alone.';
  }

  // Extract citable facts from scraped pages using NLP
  let citableFacts = research ? extractCitableFacts(research, options.verbose) : [];

  // AEO competitive intelligence from gap analysis
  const aeoIntel = ctx.options.aeoIntel;
  let aeoSection = '';
  if (aeoIntel?.writingGuidance) {
    const wg = aeoIntel.writingGuidance;
    const parts: string[] = [];
    parts.push(`Gap theme: ${aeoIntel.gapTheme}`);
    if (aeoIntel.dominantCompetitors.length > 0) {
      parts.push(`Competitors dominating this space: ${aeoIntel.dominantCompetitors.join(', ')}`);
    }
    parts.push(`Suggested angle: ${wg.suggestedAngle}`);
    aeoSection = `\n## AI Answer Engine Intelligence\n${parts.join('\n')}\n`;
  }

  // Inject brain dump context if present
  const braindumpSection = article.braindump
    ? `\n## Author's Direction (Brain Dump) — HIGHEST PRIORITY\nThe author provided the following notes. This is the source of the article's UNIQUE value. Anchor the uniqueAngle and the whole brief on the author's original perspective and any first-hand/proprietary data here. Do NOT flatten it into a generic match of what already ranks; where the author's angle differs from the SERP consensus, favor the author's angle — that difference is the point.\n\n${article.braindump}\n\nExtracted angle & unique value to lead with: ${article.braindumpAngle || 'N/A'}\n`
    : '';

  // Cluster context for hub/spoke awareness
  const clusterId = run.clusterId ?? null;
  const clusterRole = run.clusterRole ?? 'standalone';
  let clusterSection = '';

  if (clusterId && clusterRole !== 'standalone') {
    const cluster = getCluster(siteId, clusterId);

    if (cluster) {
      const siblingLines = cluster.spokes
        .map((s) => `- "${s.anchorText || s.slug}" → /blog/${s.slug}`)
        .join('\n');
      const hubLine = cluster.hubSlug
        ? `Hub article: /blog/${cluster.hubSlug}`
        : 'Hub article: not yet published';

      if (clusterRole === 'hub') {
        // Read pending queue entries to get planned spoke topics
        let plannedSpokeSection = '';
        try {
          const pendingQueue = listQueue(siteId, clusterId);
          const pendingSpokes = pendingQueue.filter(
            (e) => (e.clusterRole as string) === 'spoke',
          );
          if (pendingSpokes.length > 0) {
            const plannedLines = pendingSpokes.map((e) => {
              const kw = (e.keywords as string) || '(no keywords)';
              const q = (e.questions as string) || '';
              return `- "${kw}"${q ? ` — ${q}` : ''}`;
            }).join('\n');
            plannedSpokeSection = `
Planned spoke topics (in queue, not yet written — cover each as a section):
${plannedLines}
`;
          }
        } catch {
          // Queue read failure is non-fatal — proceed without planned spokes
        }

        clusterSection = `
## Cluster Context (You Are Writing the HUB Article)
Cluster: "${cluster.title}"
Target keyword: ${cluster.targetKeyword}
${hubLine}

Existing spoke articles in this cluster:
${siblingLines || '(none yet)'}
${plannedSpokeSection}
Hub brief instructions:
- This is the comprehensive pillar page for the entire topic cluster
- Target word count: 2000-5000 words (override the content type default)
- Cover the topic broadly — every spoke topic (published AND planned) should be mentioned and linked or referenced
- For published spokes: link directly to /blog/{slug}
- For planned spokes: write a substantive section covering that angle so the spoke can later deep-dive further
- Structure as a definitive guide that a reader could bookmark as their single reference
- Include a "What You'll Learn" or overview section early that maps to spoke topics
`;
      } else {
        clusterSection = `
## Cluster Context (You Are Writing a SPOKE Article)
Cluster: "${cluster.title}"
Target keyword: ${cluster.targetKeyword}
${hubLine}

Sibling spoke articles already published:
${siblingLines || '(none yet)'}

Spoke brief instructions:
- This is a focused deep-dive within the "${cluster.title}" cluster
- Reference the hub topic and 2-3 sibling topics naturally in the outline
- Do NOT duplicate content covered by sibling articles — go deeper on this specific angle
- The heading outline should complement, not overlap with, sibling articles
`;
      }
    }
  }

  const brand = formatBrandKitSection(brandKit, 'foundations', 'writingRules');
  // Explicit sections — `slice(0, 2)` happened to be product + contact, so
  // competitors and industry context never reached the brief.
  const knowledge = formatKnowledgeSection(knowledgeBase, 'product', 'competitors', 'industryContext');

  const briefExtra = typeConfig.briefInstructions ? `\nAdditional instructions: ${typeConfig.briefInstructions}` : '';

  const citableFactsSection = citableFacts.length > 0
    ? `\n\n## Citable Facts from Research
The following facts were extracted from competitor pages. Select 4-8 that are most relevant
to the article topic and include them in the citableFacts array with their source URLs:

${citableFacts.map((f, i) => `${i + 1}. "${f.fact}" — ${f.sourceUrl} — "${f.sourceTitle}"`).join('\n')}`
    : '';

  // Stable, per-site preamble (brand + knowledge) — cached across article runs.
  const cachePrefix = `You are an expert SEO content strategist for ${site.domain}.

${brand}

${knowledge}`;

  const systemPrompt = `Your job is to create a detailed content brief for a ${run.type} article.${briefExtra}

${neverNameRule(neverNameOf(site))}

CRITICAL — Style Rule:
- NEVER use em dashes (—) or double hyphens (--) in titles, excerpts, outlines, or any output. Use periods, commas, or rewrite the sentence.

CRITICAL — SERP Intent Analysis:
Before writing the brief, analyze the SERP data below. Look at the top 10 result titles, domains, and snippets.
Determine what the searcher ACTUALLY wants when they type this query.

For example:
- If top results are from large review publishers or national newspapers reviewing mainstream consumer products, the searcher wants a neutral comparison, NOT a brand pitch.
- If top results are review roundups or buying guides, the searcher wants help choosing.
- If top results are genuinely about the topic the brand sells, the article can be more directly about ${site.domain}'s approach.

Your article brief MUST match the dominant search intent. Write the best possible answer to what the searcher is actually looking for. ${site.domain} will be woven in naturally by a later stage — do NOT position the article around ${site.domain} or its products. Write a genuinely helpful, intent-matching article.

CRITICAL — Differentiation over imitation:
Matching intent means matching the reader's QUESTION and the STRUCTURE they expect — it does NOT mean rewriting the top-ranking result. The brief's job is to make this the ONE source that has data, examples, or a point of view the others lack. Lead with what is unique (especially anything in the Author's Direction), and use the SERP to shape format and coverage, not to homogenize the substance. Original first-hand data and a distinct POV are exactly what win featured snippets and citations in AI answer engines (ChatGPT, Perplexity, Google AI Overviews).

Output ONLY valid JSON matching this exact structure (no markdown, no explanation):
{
  "serpIntent": "One sentence describing what the searcher actually wants based on SERP analysis",
  "serpCategory": "The dominant category/topic of top results (e.g. 'espresso machine reviews', 'home barista tips', 'coffee subscription comparison')",
  "clusterId": "${clusterId || 'null'} (pass through unchanged)",
  "clusterRole": "${clusterRole} (pass through unchanged)",
  "siblingContext": [] (array of {title, slug, targetKeyword} for sibling articles — populate from cluster context above, or empty array if standalone),
  "title": "SEO-optimized title under 60 chars that matches searcher intent and stands out from the top 10 results",
  "targetKeyword": "primary keyword phrase",
  "lsiKeywords": ["keyword1", "keyword2", "keyword3"],
  "excerpt": "SERP-optimized meta description, 120-155 chars. Rules: (1) Lead with the answer or hook, not a question. (2) Differentiate from the snippets shown in the SERP data — if everyone says 'best espresso machines', say something different. (3) Include a specific detail (number, year, unique angle) that makes the searcher choose this result over positions 1-2. (4) Do NOT mention ${site.domain} or sound like marketing copy.",
  "headingOutline": ["H2: First Section", "H3: Subsection", "H2: Second Section"] (do NOT include FAQ, "Frequently Asked Questions", or Q&A sections — FAQs are generated separately),
  "keyTakeaways": ["3-5 bullet points, each starts with a bolded label (e.g. **Earning Potential:** Save $60-180/year...)"],
  "uniqueAngle": "The article's core differentiator — anchored on the author's original perspective and proprietary/first-hand data (from Author's Direction, if present); otherwise the genuine gap the SERP leaves unfilled. This is what the writer will lead with.",
  "competitorGaps": ["Gap 1", "Gap 2"],
  "citableFacts": [{"fact": "exact fact text", "sourceUrl": "https://...", "sourceTitle": "Page Title"}]
}${citableFacts.length > 0 ? '\n\nFor citableFacts: select 4-8 facts from the Citable Facts section below. Copy each fact, sourceUrl, and sourceTitle exactly as provided — do NOT modify URLs or rephrase facts.' : '\n\nFor citableFacts: return an empty array [] if no citable facts were provided.'}`;

  const userPrompt = `Create a content brief for a ${run.type} article.

Questions to answer: ${run.questions || 'N/A'}
Keywords: ${run.keywords || 'N/A'}
Products to cover: ${options.products?.join(', ') || 'N/A'}
Brands: ${run.brands || 'N/A'}
Topics: ${run.topics || 'N/A'}
${braindumpSection}${aeoSection}${clusterSection}
${serpSummary}${citableFactsSection}`;

  const brief = await askClaudeJson<ContentBrief>(systemPrompt, userPrompt, {
    maxTokens: 4096,
    temperature: 0.5,
    cachePrefix,
  });

  // Ensure required fields have defaults
  if (!brief.citableFacts) {
    brief.citableFacts = [];
  }
  if (!brief.serpIntent) {
    brief.serpIntent = '';
  }
  if (!brief.serpCategory) {
    brief.serpCategory = '';
  }
  if (!brief.clusterId) {
    brief.clusterId = clusterId;
  }
  if (!brief.clusterRole) {
    brief.clusterRole = clusterRole;
  }
  if (!brief.siblingContext) {
    brief.siblingContext = [];
  }

  updateArticle(siteId, run.id, { brief });
}

/**
 * Extract citable facts from scraped pages using compromise NLP.
 * A citable fact is a sentence containing both a number/money entity AND
 * an organization/person/place — concrete data tied to a named entity.
 */
function extractCitableFacts(research: ResearchData, verbose: boolean): CitableFact[] {
  const allPages: ScrapedPage[] = [];

  for (const page of research.scrapedPages) {
    allPages.push(page);
  }
  if (research.supplementarySearches) {
    for (const s of research.supplementarySearches) {
      for (const page of s.scrapedPages) {
        allPages.push(page);
      }
    }
  }

  const facts = extractCitableFactsFromPages(allPages, verbose);

  if (verbose) {
    console.log(chalk.dim(`    Extracted ${facts.length} citable facts from ${allPages.length} research pages`));
  }

  return facts;
}

/**
 * Core NLP extraction: find sentences with a number/money entity AND a named entity.
 * Reusable across primary research pages and Exa boost pages.
 */
function extractCitableFactsFromPages(pages: ScrapedPage[], _verbose: boolean): CitableFact[] {
  const facts: CitableFact[] = [];
  const seenEntities = new Set<string>();
  // Cap facts per source so one fact-dense page can't dominate the bank —
  // a fact bank drawn from many domains produces a better-sourced article.
  const perSourceCount = new Map<string, number>();

  for (const page of pages) {
    if ((perSourceCount.get(page.url) ?? 0) >= MAX_FACTS_PER_SOURCE) continue;

    // Truncate to first 5000 chars to keep NLP fast
    const text = page.markdown.slice(0, 5000);
    const doc = nlp(text);
    const sentences = doc.sentences();

    sentences.forEach((sentence: any) => {
      const sentenceText: string = sentence.text().trim();

      // Skip very short or very long sentences
      if (sentenceText.length < 30 || sentenceText.length > 300) return;

      // Check for number/money entities
      const money = sentence.money().out('array') as string[];
      const numbers = sentence.numbers().out('array') as string[];
      const hasQuantity = money.length > 0 || numbers.length > 0;
      if (!hasQuantity) return;

      // Check for named entities (organizations, people, places)
      const orgs = sentence.organizations().out('array') as string[];
      const people = sentence.people().out('array') as string[];
      const places = sentence.places().out('array') as string[];
      const namedEntities = [...orgs, ...people, ...places];
      if (namedEntities.length === 0) return;

      // Dedup by entity key (lowercase sorted entities)
      const entityKey = namedEntities.map((e) => e.toLowerCase()).sort().join('|');
      if (seenEntities.has(entityKey)) return;

      const used = perSourceCount.get(page.url) ?? 0;
      if (used >= MAX_FACTS_PER_SOURCE) return;

      seenEntities.add(entityKey);
      perSourceCount.set(page.url, used + 1);

      facts.push({
        fact: sentenceText,
        sourceUrl: page.url,
        sourceTitle: page.title,
      });
    });
  }

  // Keep top 10
  return facts.slice(0, 10);
}
