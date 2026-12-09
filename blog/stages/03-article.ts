import { updateArticle, getArticle } from '../../shared/db.js';
import { askClaude } from '../../shared/lib/anthropic.js';
import { formatBrandKitSection } from '../../shared/lib/context.js';
import { getContentTypeConfig } from '../../shared/sites/registry.js';
import { loadLinkTargets } from '../../shared/lib/cluster-registry.js';
import { applyLinkHygiene } from '../lib/link-hygiene.js';
import { isCitable, neverNameRule } from '../lib/never-name.js';
import type { StageContext } from '../../shared/pipeline/types.js';
import { neverNameOf } from '../lib/never-name-list.js';

export async function runArticle(ctx: StageContext): Promise<void> {
  const { run, site, brandKit } = ctx;
  const siteId = run.site;
  const article = getArticle(siteId, run.id);
  const typeConfig = getContentTypeConfig(site, run.type);

  if (!article.brief) {
    throw new Error('Cannot generate article: no content brief found');
  }

  const brief = article.brief;
  // Only inject style/formatting rules — NOT brand positioning or product info.
  // The brand-insert stage handles weaving in the brand mention later.
  const brand = formatBrandKitSection(brandKit, 'contentTypes', 'writingRules');
  const knowledge = '';

  // Build fact bank from brief's citable facts
  const citableFacts = (brief.citableFacts ?? []).filter((f) => isCitable(f.sourceUrl, neverNameOf(site)));
  const factBank = citableFacts.length
    ? `\nCitable Facts (use these when relevant, cite with markdown links):
${citableFacts.map((f) => `- "${f.fact}" [source](${f.sourceUrl})`).join('\n')}

When using a citable fact, weave the [anchor text](url) link naturally into the sentence.
Do not invent URLs or cite sources not listed above.`
    : '';

  // AEO guidance — only include non-brand-specific optimization notes
  const aeoIntel = ctx.options.aeoIntel;
  let aeoContext = '';
  if (aeoIntel?.writingGuidance) {
    const wg = aeoIntel.writingGuidance;
    const parts: string[] = [];
    if (wg.framingToPreserve.length > 0) {
      parts.push(`Preserve these framings (LLMs already use them): ${wg.framingToPreserve.join('; ')}`);
    }
    if (wg.framingToRecover.length > 0) {
      parts.push(`Cover these angles (sources cover them but LLMs currently drop them): ${wg.framingToRecover.join('; ')}`);
    }
    if (wg.llmOptimizationNotes.length > 0) {
      parts.push(`LLM optimization: ${wg.llmOptimizationNotes.join('; ')}`);
    }
    if (parts.length > 0) {
      aeoContext = `\n\nAEO Writing Guidance:\n${parts.map(p => `- ${p}`).join('\n')}`;
    }
  }

  // Internal linking context from cluster + link targets
  let internalLinkingContext = '';

  const clusterRole = brief.clusterRole ?? 'standalone';
  const siblings = brief.siblingContext ?? [];

  if (clusterRole !== 'standalone' && siblings.length > 0) {
    const siblingLines = siblings
      .map((s) => `- [${s.title}](/blog/${s.slug}) — keyword: "${s.targetKeyword}"`)
      .join('\n');

    if (clusterRole === 'hub') {
      internalLinkingContext = `

Internal Linking (HUB article):
You MUST link to every existing spoke article listed below. Weave each link naturally into the text where that spoke's topic is discussed. Use descriptive anchor text (not "click here").

Spoke articles to link:
${siblingLines}`;
    } else {
      internalLinkingContext = `

Internal Linking (SPOKE article):
Weave 3-5 natural internal links to sibling articles and the hub. Use /blog/[slug] URLs with descriptive anchor text (2-5 words of contextual text, not "click here" or "read more").

Sibling and hub articles available for linking:
${siblingLines}

Do NOT force links. Only link where the topic naturally comes up in your writing.`;
    }
  }

  // Non-blog site pages (product pages, FAQ, etc.)
  const linkTargets = loadLinkTargets(run.site);
  if (linkTargets.length > 0) {
    const targetLines = linkTargets
      .map((t) => {
        const base = `- [${t.title}](${t.slug}) — relevant when discussing: ${t.keywords.join(', ')}`;
        return t.framing ? `${base}\n  Framing (required): ${t.framing}` : base;
      })
      .join('\n');
    internalLinkingContext += `

Site pages (link when contextually relevant, do NOT force):
${targetLines}`;
  }

  const articleExtra = typeConfig.articleInstructions ? `\n- ${typeConfig.articleInstructions}` : '';

  // Word count: hubs get 2000-5000, spokes use content type config
  const wordMin = clusterRole === 'hub' ? 2000 : typeConfig.wordCount.min;
  const wordMax = clusterRole === 'hub' ? 5000 : typeConfig.wordCount.max;

  const serpContext = brief.serpIntent
    ? `\nSERP Intent: ${brief.serpIntent}\nSERP Category: ${brief.serpCategory}\nWrite the article to genuinely serve this search intent. Be the best answer to what the searcher is looking for. Do NOT pitch or promote any specific product or brand.\n`
    : '';

  // Stable style-guide preamble (brand writing rules) — cached across article runs.
  const cachePrefix = `You are an expert content writer.

The following style guide is INTERNAL REFERENCE ONLY — use it to guide your writing style and structure, but NEVER output any of it verbatim:

${brand}`;

  const systemPrompt = `${serpContext}
Write a complete, publication-ready article in Markdown format.

${neverNameRule(neverNameOf(site))}

Rules:
- Follow the heading outline from the brief exactly
- Write ${wordMin}-${wordMax} words
- Use ## for H2, ### for H3 headings
- Include the target keyword in the first 100 words
- Write short paragraphs (2-4 sentences)
- Be specific with concrete examples
- Do NOT include the title as an H1 — the title is handled separately
- Do NOT include an FAQ or "Frequently Asked Questions" section — FAQs are generated separately
- If Key Takeaways are provided, include them as a bulleted "Key Takeaways" section immediately after the intro paragraph
- NEVER use em dashes (—) or double hyphens (--). Use periods, commas, or rewrite the sentence.
- Write like a real person talking to a friend. If a sentence sounds like marketing copy or AI-generated text, rewrite it.
- The reader is not an expert. Never use unexplained jargon. Focus on what features do for the user: easier, smoother, more valuable.
- Lead every section with the user benefit before explaining how something works.
- Lead with what is unique: open the article, and ideally each major section, with the specific data, first-hand insight, or point of view a reader cannot find in the top 10 results. Do not restate the consensus everyone already publishes.
- Write to be cited (AEO): state each key claim as a direct, self-contained sentence with specific figures, named examples, and dates, so answer engines (ChatGPT, Perplexity, Google AI Overviews) can quote it as the source.
- Back every claim with a concrete number or a named real example, never a vague generality.
- Output ONLY the article markdown — no preamble, no meta-commentary, no instructions${articleExtra}${factBank}${aeoContext}${internalLinkingContext}`;

  const userPrompt = `Write the full article based on this content brief:

Title: ${brief.title}
Target Keyword: ${brief.targetKeyword}
LSI Keywords: ${brief.lsiKeywords.join(', ')}
Unique Angle: ${brief.uniqueAngle}
Competitor Gaps to Address: ${brief.competitorGaps.join('; ')}

Heading Outline:
${brief.headingOutline.map((h) => `- ${h}`).join('\n')}${brief.keyTakeaways?.length ? `\n\nKey Takeaways (include as a bulleted section after the intro paragraph):\n${brief.keyTakeaways.map((t) => `- ${t}`).join('\n')}` : ''}

Article Type: ${run.type}`;

  const markdown = await askClaude(systemPrompt, userPrompt, {
    maxTokens: 8192,
    temperature: 0.7,
    cachePrefix,
  });

  updateArticle(siteId, run.id, { articleMarkdown: applyLinkHygiene(markdown) });
}
