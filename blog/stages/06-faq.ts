import { getArticle, updateArticle } from '../../shared/db.js';
import { askClaudeJson } from '../../shared/lib/anthropic.js';
import { formatBrandKitSection } from '../../shared/lib/context.js';
import { listQueue } from '../../shared/lib/queue.js';
import { namedCompanies, neverNameRule } from '../lib/never-name.js';
import type { StageContext, FaqItem } from '../../shared/pipeline/types.js';
import { neverNameOf } from '../lib/never-name-list.js';

export async function runFaq(ctx: StageContext): Promise<void> {
  const { run, site, brandKit } = ctx;
  const siteId = run.site;
  const article = getArticle(siteId, run.id);

  if (!article.articleMarkdown || !article.brief) {
    throw new Error('Cannot generate FAQ: missing article or brief');
  }

  const brand = formatBrandKitSection(brandKit, 'foundations', 'writingRules');

  const clusterRole = article.brief.clusterRole ?? 'standalone';
  const siblingContext = article.brief.siblingContext ?? [];
  const clusterId = ctx.run.clusterId ?? null;

  let clusterFaqInstructions = '';
  if (clusterRole === 'hub') {
    // Collect spoke topics from both published siblings and pending queue
    const spokeTopics: string[] = siblingContext.map((s) => `"${s.title}"`);

    if (clusterId) {
      try {
        const pendingQueue = listQueue(ctx.run.site, clusterId);
        const pendingSpokes = pendingQueue.filter(
          (e) => (e.clusterRole as string) === 'spoke',
        );
        for (const e of pendingSpokes) {
          const kw = (e.keywords as string) || '';
          if (kw) spokeTopics.push(`"${kw}"`);
        }
      } catch {
        // Non-fatal — queue may not exist yet
      }
    }

    if (spokeTopics.length > 0) {
      clusterFaqInstructions = `
This is a HUB (pillar) article for a topic cluster. Generate cluster-scoped FAQ questions that:
- Span the entire topic, not just this article's specific content
- Include 1-2 questions that bridge to spoke topics (${spokeTopics.join(', ')})
- Serve as an FAQ for the whole cluster, not just one article
`;
    }
  }

  const systemPrompt = `You are an SEO expert creating FAQ structured data for ${site.domain}.

${brand}
${clusterFaqInstructions}
${neverNameRule(neverNameOf(site))}

Rules:
- Generate 4-6 FAQ pairs
- Questions should be natural language questions people actually search for
- Answers must be 2-3 sentences, concise, and answer-first (start with the direct answer)
- Include the target keyword naturally in at least 2 answers
- Prioritize "People Also Ask" style questions
- NEVER use em dashes (—) or double hyphens (--). Use periods, commas, or rewrite the sentence.
- Write in plain language. No unexplained jargon. Focus on user benefits.
- Output ONLY a valid JSON array: [{"question": "...", "answer": "..."}]
- No markdown, no explanation, just the JSON array`;

  const userPrompt = `Generate FAQ pairs for this article.

Title: ${article.brief.title}
Target Keyword: ${article.brief.targetKeyword}

Article content (for context):
${article.articleMarkdown.slice(0, 4000)}`;

  const raw = await askClaudeJson<unknown>(systemPrompt, userPrompt, {
    maxTokens: 2048,
    temperature: 0.5,
  });
  // Shape-check: an object-shaped FAQ used to fail only at publish, after which
  // `retry` could never regenerate it because the stage was marked complete.
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as any)?.faq) ? (raw as any).faq : null;
  const shaped: FaqItem[] = (list ?? [])
    .filter((x: any) => x && typeof x.question === 'string' && typeof x.answer === 'string')
    .map((x: any) => ({ question: x.question.trim(), answer: x.answer.trim() }));
  if (shaped.length === 0) {
    throw new Error('FAQ stage: model returned no {question, answer} pairs');
  }
  // The prompt forbids naming companies; a pair that does anyway is dropped, not published.
  const faq = shaped.filter((item) => namedCompanies(`${item.question} ${item.answer}`, neverNameOf(site)).length === 0);
  if (faq.length === 0) {
    throw new Error('FAQ stage: every generated pair named a company this site does not name; run the stage again');
  }

  updateArticle(siteId, run.id, { faq });
}
