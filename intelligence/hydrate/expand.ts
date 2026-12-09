import { askClaudeJson } from '../../shared/lib/anthropic.js';
import type { GapTheme } from '../aeo/gaps.js';
import type { AeoIntel } from '../../shared/pipeline/types.js';
import type { ArticleTarget } from './types.js';

interface ClaudeArticleTarget {
  keywords: string;
  questions: string;
  contentType: string;
  clusterRole: 'hub' | 'spoke';
  focusQueries: string[];
  rationale: string;
}

function themeToAeoIntel(theme: GapTheme): AeoIntel {
  return {
    gapTheme: theme.id,
    dominantCompetitors: theme.dominantCompetitors,
    llmAngles: theme.llmAngles,
    framingAnalysis: theme.framingAnalysis,
    writingGuidance: {
      suggestedAngle: theme.suggestedContentAngle,
      framingToPreserve: theme.framingAnalysis.preserved,
      framingToRecover: theme.framingAnalysis.dropped,
      competitorCounterpoints: theme.dominantCompetitors.map(
        c => `Differentiate from ${c}'s approach`,
      ),
      llmOptimizationNotes: [
        ...theme.framingAnalysis.added.map(a => `Address LLM-generated angle: ${a}`),
        ...theme.framingAnalysis.distorted.map(d => `Correct distortion: ${d}`),
      ],
    },
  };
}

const SYSTEM_PROMPT = `You are a content strategist refining AEO gap themes into article targets for a content queue.

RULES:
- Default to ONE article per theme. Only split if queries have genuinely different search intents.
- Maximum 3 article targets per theme.
- Every article target MUST be grounded in the theme's suggestedContentAngle. You may narrow the angle, never replace it.
- Keywords MUST be extracted from the theme's actual queries. Do not invent keywords.
- Article titles must reference specific claims, comparisons, or insights from the framing analysis. Generic titles like "Best X Products 2026" are rejected.
- Do not add queries that aren't in the theme.
- Do not soften competitive positioning.
- clusterRole is always "spoke". Hub articles are generated separately via --hub flag.

For each article target, output:
{
  "keywords": "3-4 comma-separated SEO terms from the theme's queries",
  "questions": "the primary natural search query this article answers (from the theme)",
  "contentType": "one of the available types",
  "clusterRole": "spoke (always spoke — hubs are generated separately)",
  "focusQueries": ["subset of theme queries this article targets"],
  "rationale": "why this is one article vs split, and how it maps to the theme's angle"
}`;

function buildUserPrompt(theme: GapTheme, contentTypeNames: string[]): string {
  const queries = theme.queries.map((q, i) => `${i + 1}. ${q}`).join('\n');
  const llmAngles = theme.llmAngles.map((a, i) => `${i + 1}. ${a}`).join('\n');

  return `Theme: ${theme.label}
Priority: ${theme.priority}
Cluster: ${theme.clusterId}

Queries (${theme.queries.length}):
${queries}

Dominant competitors: ${theme.dominantCompetitors.join(', ')}

How LLMs frame answers:
${llmAngles}

Framing analysis:
- Preserved (LLMs keep from sources): ${theme.framingAnalysis.preserved.join('; ')}
- Dropped (LLMs ignore from sources): ${theme.framingAnalysis.dropped.join('; ')}
- Added (LLMs invent): ${theme.framingAnalysis.added.join('; ')}
- Distorted (LLMs misrepresent): ${theme.framingAnalysis.distorted.join('; ')}

Suggested content angle:
${theme.suggestedContentAngle}

Available content types: ${contentTypeNames.join(', ')}

Generate article target(s) for this theme. Output a JSON array.`;
}

export async function expandTheme(
  theme: GapTheme,
  contentTypeNames: string[],
): Promise<ArticleTarget[]> {
  try {
    const rawTargets = await askClaudeJson<ClaudeArticleTarget[]>(
      SYSTEM_PROMPT,
      buildUserPrompt(theme, contentTypeNames),
      { temperature: 0.3 },
    );

    const aeoIntel = themeToAeoIntel(theme);
    const validTypes = new Set(contentTypeNames);

    return rawTargets
      .filter(t => validTypes.has(t.contentType))
      .slice(0, 3)
      .map(t => ({
        keywords: t.keywords,
        questions: t.questions,
        contentType: t.contentType,
        clusterRole: 'spoke' as const,
        clusterId: theme.clusterId,
        focusQueries: t.focusQueries,
        themeId: theme.id,
        aeoIntel,
      }));
  } catch (err: any) {
    console.log(`    Warning: Theme expansion failed for "${theme.label}": ${err.message}`);
    return [];
  }
}
