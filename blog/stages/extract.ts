import { askClaudeJson } from '../../shared/lib/anthropic.js';

export interface BraindumpExtraction {
  keywords: string;
  questions: string[];
  topics: string;
  angle: string;
  uniqueValue: string;
  claimsToVerify: string[];
}

export async function extractFromBraindump(
  braindumpText: string,
  contentType: string,
): Promise<BraindumpExtraction> {
  const systemPrompt = `You are an SEO content strategist. Analyze a brain dump and extract structured inputs for an article pipeline.

The content type is "${contentType}".

Output ONLY valid JSON matching this exact structure:
{
  "keywords": "primary SEO keyword phrase + secondary terms (what someone would Google)",
  "questions": ["3-5 questions the article should answer (drives PAA targeting)"],
  "topics": "Core topic summary in one line",
  "angle": "The author's distinct perspective, thesis, or argument from the brain dump",
  "uniqueValue": "The single most original thing in these notes — first-hand data, proprietary numbers, named real examples, or a contrarian take — that does NOT already exist across the top-ranking articles. This is the differentiator the piece should lead with.",
  "claimsToVerify": ["Third-party factual claims, stats, or figures that need EXTERNAL sourcing, phrased as search queries (e.g. 'home espresso machine market size 2025'). Do NOT include the author's own first-hand/proprietary data here — that belongs in uniqueValue and should be featured, not externally verified. Empty array if none."]
}

For keywords: think about what a user would type into Google to find this content.
For questions: frame them as "People Also Ask" style questions.
For uniqueValue: this is the most important field for standing out — capture the proprietary data or point of view only this author has, the thing that makes the article worth publishing over what already ranks.
For claimsToVerify: only third-party factual claims/statistics that need an external citation — not opinions, and not the author's own data.`;

  const userPrompt = `Extract structured pipeline inputs from this brain dump:\n\n${braindumpText}`;

  return askClaudeJson<BraindumpExtraction>(systemPrompt, userPrompt, {
    maxTokens: 1024,
    temperature: 0.4,
  });
}
