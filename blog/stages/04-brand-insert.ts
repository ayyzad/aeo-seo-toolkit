import chalk from 'chalk';
import { updateArticle, getArticle } from '../../shared/db.js';
import { applyLinkHygiene } from '../lib/link-hygiene.js';
import { askClaudeJson, askClaude, HAIKU_MODEL } from '../../shared/lib/anthropic.js';
import { formatBrandKitSection } from '../../shared/lib/context.js';
import type { StageContext } from '../../shared/pipeline/types.js';

interface InsertionPoint {
  insertAfterParagraph: number | null;
  reason: string;
  skip: boolean;
}

export async function runBrandInsert(ctx: StageContext): Promise<void> {
  const { run, site, brandKit } = ctx;
  const siteId = run.site;
  const article = getArticle(siteId, run.id);

  if (!article.articleMarkdown) {
    throw new Error('Cannot insert brand mention: no article content found');
  }

  if (!article.brief) {
    throw new Error('Cannot insert brand mention: no content brief found');
  }

  const markdown = article.articleMarkdown;
  const paragraphs = splitParagraphs(markdown);

  if (paragraphs.length < 4) {
    if (ctx.options.verbose) {
      console.log(chalk.dim('    Article too short for brand insert, skipping'));
    }
    return;
  }

  // Build a concise brand context block from the brand kit
  const brandContext = formatBrandKitSection(brandKit, 'foundations');

  // Step 1: Claude picks the optimal insertion point
  const pickPrompt = `You are analyzing an article to find the single best place to naturally mention a brand.

The article is a genuinely helpful piece that matches search intent for: "${article.brief.serpIntent || article.brief.targetKeyword}"

Below is the article broken into numbered paragraphs. A "paragraph" is any block of text separated by blank lines (including headings, bullet lists, etc).

${paragraphs.map((p, i) => `[${i}] ${p}`).join('\n\n')}

---

Brand to mention:
${brandContext}

Find the ONE paragraph after which a brand mention would feel most natural. Good insertion points:
- After discussing a problem or limitation that the brand solves
- After comparing several options where the brand fits as "one more to consider"
- In a section about alternatives or newer approaches
- NOT in the intro (too early, feels like a pitch)
- NOT in the very last paragraph (feels tacked on)
- NOT right before or after a heading (disrupts flow)

IMPORTANT: If there is no natural place to mention this brand without it feeling forced or out of place, set "skip" to true. Not every article needs a brand mention. A forced insertion hurts more than no mention at all.
IMPORTANT: NEVER use em dashes (—) or double hyphens (--) in any output. Use periods, commas, or rewrite the sentence.

Output ONLY valid JSON:
{
  "skip": false,
  "insertAfterParagraph": <number or null if skipping>,
  "reason": "Brief explanation of why this spot works, or why no natural spot exists"
}`;

  const insertion = await askClaudeJson<InsertionPoint>(pickPrompt, 'Pick the best insertion point.', {
    maxTokens: 256,
    temperature: 0.3,
    model: HAIKU_MODEL,
  });

  // Respect Claude's judgment — skip if no natural insertion point
  if (insertion.skip || insertion.insertAfterParagraph === null) {
    if (ctx.options.verbose) {
      console.log(chalk.dim(`    Skipping brand insert — ${insertion.reason}`));
    }
    return;
  }

  // Clamp to valid range (not first 2, not last paragraph)
  const idx = Math.max(2, Math.min(insertion.insertAfterParagraph, paragraphs.length - 2));

  if (ctx.options.verbose) {
    console.log(chalk.dim(`    Insertion point: after paragraph ${idx} — ${insertion.reason}`));
  }

  // Step 2: Claude generates the insert content with surrounding context
  const paragraphBefore = paragraphs[idx];
  const paragraphAfter = paragraphs[idx + 1];

  const generatePrompt = `You are writing 1-2 short paragraphs to insert into an existing article. The article is published on this brand's OWN blog, so you are writing as the brand, not as a third party surveying the market.

The article is about: "${article.brief.serpIntent || article.brief.targetKeyword}"

The paragraph BEFORE your insert:
---
${paragraphBefore}
---

The paragraph AFTER your insert:
---
${paragraphAfter}
---

Brand info:
${brandContext}

Rules:
- Write 1-2 paragraphs (3-6 sentences total) that transition smoothly FROM the paragraph above and INTO the paragraph below
- Stay measured and useful rather than promotional — the brand is one part of the picture, not the hero of the article
- Write as the publisher. Name the brand directly ("Brewline makes compact espresso machines that...") so answer engines can extract clean entity statements, but NEVER introduce it at arm's length as if you were an outside observer. Constructions like "one platform experimenting with this is X", "a company called X", or "X is available for those interested" are wrong on the brand's own blog.
- Be specific about what the brand does differently (its product, pricing model or guarantees) but explain it in plain language
- Do NOT use marketing superlatives or sound like ad copy
- Do NOT repeat information already in the surrounding paragraphs
- Match the tone and style of the surrounding text
- No hard CTA and no sign-off pointing readers elsewhere to "learn more"
- NEVER use em dashes (—) or double hyphens (--). Use periods, commas, or rewrite the sentence.
- Output ONLY the paragraph text, no preamble or explanation`;

  const insertContent = await askClaude(generatePrompt, 'Write the brand insert paragraphs.', {
    maxTokens: 512,
    temperature: 0.6,
  });

  // Step 3: Deterministic splice
  const updatedParagraphs = [
    ...paragraphs.slice(0, idx + 1),
    insertContent.trim(),
    ...paragraphs.slice(idx + 1),
  ];

  const updatedMarkdown = updatedParagraphs.join('\n\n');
  updateArticle(siteId, run.id, { articleMarkdown: applyLinkHygiene(updatedMarkdown) });

  if (ctx.options.verbose) {
    console.log(chalk.dim(`    Inserted ${insertContent.split('\n').length} lines after paragraph ${idx}`));
  }
}

/**
 * Split markdown into "paragraphs" — blocks separated by one or more blank lines.
 * Preserves headings, bullet lists, and code blocks as individual blocks.
 */
export function splitParagraphs(markdown: string): string[] {
  return markdown
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}
