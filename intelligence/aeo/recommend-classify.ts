/** The Claude call behind recommended-vs-mentioned (pure helpers live in recommend.ts). */

import { askClaudeJson, HAIKU_MODEL } from '../../shared/lib/anthropic.js';
import type { BrandMatcher } from './brands.js';
import { normalizeRecommended } from './recommend.js';

const SYSTEM = `You read one AI assistant answer and list the products or companies it RECOMMENDS to the person asking.

Recommended = the answer presents it as a good choice for this person (a pick, a top option, "use X", a ranked or listed option offered as worth using).
Not recommended:
- a product named only in a warning, a caveat, a downside, or "avoid"
- the product the question asks for alternatives to ("alternatives to X" never recommends X)
- a product listed as existing with no verdict, or named only as background
- generic categories ("a kitchen appliance", "spreadsheets", "your local shop")

Return JSON only: {"recommended": ["Name", ...]} in the order the answer gives them, using the product's own name as written in the answer. [] when it recommends no product.`;

/** Classify one answer. Never throws: a failed call leaves the answer unclassified (undefined). */
export async function classifyRecommendations(
  question: string,
  answerText: string,
  matchers: BrandMatcher[],
): Promise<string[] | undefined> {
  if (!answerText.trim()) return undefined;
  const tracked = matchers.map((m) => m.spec.name).join(', ');
  try {
    const parsed = await askClaudeJson<{ recommended?: unknown }>(
      SYSTEM,
      `Question asked: ${question}\n\nBrands we track (use these spellings when the answer means one of them): ${tracked}\n\nAnswer:\n${answerText.slice(0, 12000)}`,
      { maxTokens: 600, temperature: 0, model: HAIKU_MODEL },
    );
    return normalizeRecommended(parsed?.recommended, question, matchers);
  } catch {
    return undefined;
  }
}
