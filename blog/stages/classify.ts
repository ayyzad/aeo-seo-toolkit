import { askClaudeJson } from '../../shared/lib/anthropic.js';
import type { SiteConfig } from '../../shared/sites/types.js';

interface ClassifyResult {
  type: string;
  reasoning: string;
}

export async function classifyBraindump(
  braindumpText: string,
  site: SiteConfig,
): Promise<ClassifyResult> {
  // Exclude types that should only be assigned manually via --type
  const MANUAL_ONLY_TYPES = ['product-updates'];

  const typeDescriptions = site.contentTypes
    .filter((ct) => !MANUAL_ONLY_TYPES.includes(ct.name))
    .map((ct) => {
      const brief = ct.briefInstructions ? ` — ${ct.briefInstructions}` : '';
      return `- "${ct.name}"${brief}`;
    })
    .join('\n');

  const systemPrompt = `You are a content classifier for ${site.domain}.
Given a brain dump (raw notes/ideas), determine which content type best fits.

Available content types:
${typeDescriptions}

Output ONLY valid JSON:
{
  "type": "the-content-type-name",
  "reasoning": "One sentence explaining why this type fits best"
}`;

  const userPrompt = `Classify this brain dump into the best content type:\n\n${braindumpText}`;

  const result = await askClaudeJson<ClassifyResult>(systemPrompt, userPrompt, {
    maxTokens: 256,
    temperature: 0.3,
  });

  // Validate the returned type exists and isn't manual-only
  const validTypes = site.contentTypes
    .filter((ct) => !MANUAL_ONLY_TYPES.includes(ct.name))
    .map((ct) => ct.name);
  if (!validTypes.includes(result.type)) {
    throw new Error(
      `Classifier returned invalid type "${result.type}". Valid types: ${validTypes.join(', ')}`,
    );
  }

  return result;
}
