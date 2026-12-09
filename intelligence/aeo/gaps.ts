import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import chalk from 'chalk';
import { getSiteDir } from '../../shared/sites/registry.js';
import { askClaudeJson } from '../../shared/lib/anthropic.js';
import { loadClusters } from '../../shared/lib/cluster-registry.js';
import type { FramingAnalysis } from '../../shared/pipeline/types.js';
import { isScored, type ScanResult } from './report.js';
import type { AccuracyScore, GapClass } from './types.js';

// Re-export for convenience
export type { FramingAnalysis } from '../../shared/pipeline/types.js';

// -- Types ------------------------------------------------------------------

export interface GapTheme {
  id: string;
  label: string;
  clusterId: string;
  queries: string[];
  dominantCompetitors: string[];
  llmAngles: string[];
  framingAnalysis: FramingAnalysis;
  suggestedContentAngle: string;
  priority: 'high' | 'medium';
}

/**
 * A prompt where the brand IS mentioned but the answer is wrong, thin, or
 * never links to us. These are the cheapest AEO wins (fix a claim, earn a
 * citation) and were invisible to the hydrator's theme clustering.
 */
export interface FrameGap {
  promptId: string;
  question: string;
  clusterId: string;
  brandAxis: string;
  claim: string;
  gapClass: Extract<GapClass, 'wrong-frame' | 'partial' | 'cite-gap'>;
  accuracy: AccuracyScore;
  engines: { chatgpt?: AccuracyScore; gemini?: AccuracyScore };
  competitorsMentioned: string[];
  citedDomains: string[];
  /** The sentence the engine attached to us, when it reported one. */
  quote?: string;
}

export interface GapFile {
  generatedAt: string;
  scanDate: string;
  /** 'partial' files come from --cluster runs and are written beside, never over, the full one. */
  scope?: 'full' | 'partial';
  cluster?: string;
  totalGapQueries: number;
  themes: GapTheme[];
  frameGaps?: FrameGap[];
}

// -- File I/O ---------------------------------------------------------------

const GAP_FILENAME = 'aeo-gaps.json';

function gapFileName(opts: { scope?: 'full' | 'partial'; cluster?: string } = {}): string {
  if (opts.scope === 'partial') return `aeo-gaps.${(opts.cluster ?? 'partial').replace(/[^a-z0-9_-]/gi, '-')}.json`;
  return GAP_FILENAME;
}

/** The full-panel gap file — what `hydrate` reads. */
export function readGapFile(siteId: string): GapFile | null {
  const filePath = resolve(getSiteDir(siteId), GAP_FILENAME);
  if (!existsSync(filePath)) return null;
  return JSON.parse(readFileSync(filePath, 'utf-8'));
}

/**
 * Full scans write aeo-gaps.json; partial (--cluster) scans write
 * aeo-gaps.<cluster>.json. A 7-prompt cluster run once replaced the 45-prompt
 * analysis and the hydrator only saw one cluster's themes for weeks.
 */
export function writeGapFile(
  siteId: string,
  gaps: GapFile,
  opts: { scope?: 'full' | 'partial'; cluster?: string } = {},
): string {
  const filePath = resolve(getSiteDir(siteId), gapFileName(opts));
  writeFileSync(filePath, JSON.stringify({ ...gaps, scope: opts.scope ?? gaps.scope ?? 'full', cluster: opts.cluster ?? gaps.cluster }, null, 2));
  console.log(chalk.dim(`  Wrote ${filePath}`));
  return filePath;
}

/** Prompts where we are mentioned but not winning, for the report and gap file. */
export function collectFrameGaps(results: ScanResult[], brandName?: string): FrameGap[] {
  const out: FrameGap[] = [];
  for (const r of results) {
    if (!isScored(r) || !r.mentionsOwn) continue;
    if (r.gapClass !== 'wrong-frame' && r.gapClass !== 'partial' && r.gapClass !== 'cite-gap') continue;
    const quote = [...(r.chatgpt?.attributions ?? []), ...(r.gemini?.attributions ?? [])]
      .map((a) => a.text)
      .find((t) => Boolean(brandName) && t.toLowerCase().includes(brandName!.toLowerCase()));
    out.push({
      promptId: r.promptId,
      question: r.question,
      clusterId: r.clusterId,
      brandAxis: r.brandAxis,
      claim: r.claim,
      gapClass: r.gapClass,
      accuracy: r.accuracy,
      engines: {
        ...(r.chatgpt?.mentionsOwn ? { chatgpt: r.chatgpt.accuracy } : {}),
        ...(r.gemini?.mentionsOwn ? { gemini: r.gemini.accuracy } : {}),
      },
      competitorsMentioned: [...new Set([...(r.chatgpt?.competitorsMentioned ?? []), ...(r.gemini?.competitorsMentioned ?? [])])],
      citedDomains: [...new Set([...(r.chatgpt?.citedDomains ?? []), ...(r.gemini?.citedDomains ?? [])])],
      ...(quote ? { quote: quote.slice(0, 300) } : {}),
    });
  }
  return out;
}

// -- Gap Analysis -----------------------------------------------------------

export async function analyzeGaps(
  results: ScanResult[],
  citedSourceContent: Record<string, string>,
  brandName: string,
  competitors: string[],
  siteId?: string,
): Promise<GapFile> {
  // Gap queries: scored prompts where no engine mentioned the brand. Prompts
  // with no engine answer are not gaps — they are failures.
  const gapResults = results.filter((r) => isScored(r) && !r.mentionsOwn);
  const frameGaps = collectFrameGaps(results, brandName);

  if (gapResults.length === 0) {
    return {
      generatedAt: new Date().toISOString(),
      scanDate: new Date().toISOString().split('T')[0],
      totalGapQueries: 0,
      themes: [],
      frameGaps,
    };
  }

  // Load cluster registry for anchoring (optional -- graceful fallback)
  let clusterContext = '';
  let knownClusterIds: Set<string> | null = null;
  if (siteId) {
    try {
      const clusters = loadClusters(siteId);
      knownClusterIds = new Set(clusters.map((c) => c.id));
      if (clusters.length > 0) {
        const clusterList = clusters.map(c =>
          `- id: "${c.id}", title: "${c.title}", targetKeyword: "${c.targetKeyword}"`,
        ).join('\n');
        clusterContext = `\n\n## Cluster Registry\nThese are the defined topic clusters. Anchor each theme to ONE of these cluster IDs. If a theme doesn't fit any cluster, set clusterId to "_unclustered".\n\n${clusterList}\n`;
      }
    } catch {
      // No cluster registry yet -- fall through to unanchored analysis
    }
  }

  // Build context for Claude
  const gapData = gapResults.map((r) => {
    const allCompetitors = [
      ...(r.chatgpt?.competitorsMentioned ?? []),
      ...(r.gemini?.competitorsMentioned ?? []),
    ];
    const allSources = [
      ...(r.chatgpt?.sourcesCited ?? []),
      ...(r.gemini?.sourcesCited ?? []),
    ];
    const responseTexts = [r.chatgpt?.responseText, r.gemini?.responseText]
      .filter(Boolean)
      .join('\n---\n');

    return {
      question: r.question,
      promptId: r.promptId,
      contentType: r.contentType,
      clusterId: r.clusterId ?? r.contentType,
      brandAxis: r.brandAxis,
      claim: r.claim,
      gapClass: r.gapClass,
      competitorsMentioned: [...new Set(allCompetitors)],
      sourcesCited: [...new Set(allSources)],
      llmResponses: responseTexts.slice(0, 4000),
    };
  });

  // Truncate source content for prompt
  const sourceSnippets: Record<string, string> = {};
  for (const [url, content] of Object.entries(citedSourceContent)) {
    sourceSnippets[url] = content.slice(0, 3000);
  }

  const clusterIdInstruction = clusterContext
    ? '"clusterId": "the cluster ID from the registry this theme belongs to (or _unclustered)",'
    : '"clusterId": "_unclustered",';

  const systemPrompt = `You are an AEO (Answer Engine Optimization) analyst. You cluster visibility gaps into actionable content themes.
${clusterContext}
Respond with valid JSON matching this schema:
{
  "themes": [
    {
      "id": "slug-format-id",
      "label": "Human Readable Label",
      ${clusterIdInstruction}
      "queries": ["question 1", "question 2"],
      "dominantCompetitors": ["Brand A", "Brand B"],
      "llmAngles": ["how LLMs frame answers in this space"],
      "framingAnalysis": {
        "preserved": ["angles sources use that LLMs faithfully reproduce"],
        "dropped": ["angles sources cover but LLMs ignore"],
        "added": ["angles LLMs introduce not found in sources"],
        "distorted": ["angles LLMs misrepresent from sources"]
      },
      "suggestedContentAngle": "what ${brandName} should write about to gain visibility",
      "priority": "high or medium"
    }
  ]
}`;

  const anchoringInstruction = clusterContext
    ? `\n7. Anchor each theme to the most relevant cluster from the registry. If none fit, use "_unclustered".`
    : '';

  const userPrompt = `Analyze these ${gapResults.length} queries where "${brandName}" was NOT mentioned by AI answer engines. Known competitors: ${competitors.join(', ')}.

## Gap Queries
${JSON.stringify(gapData, null, 2)}

## Cited Source Articles
${JSON.stringify(sourceSnippets, null, 2)}

Cluster these into 5-8 actionable themes. For each theme:
1. Group queries by shared user intent
2. Identify which competitors dominate
3. Note how LLMs frame their answers
4. Compare LLM framing against the cited source articles (what's preserved, dropped, added, distorted)
5. Suggest a content angle for "${brandName}" that addresses the gap
6. Assign priority: "high" if 3+ queries or strong competitive opportunity, "medium" otherwise${anchoringInstruction}

Only include themes worth acting on. If a cluster isn't actionable, exclude it.`;

  console.log(chalk.dim(`  Clustering ${gapResults.length} gap queries into themes...`));

  const result = await askClaudeJson<{ themes: GapTheme[] }>(systemPrompt, userPrompt);

  // Shape-check the model output: a hallucinated clusterId used to create an
  // orphan queue directory, and a missing `queries` array crashed hydrate.
  const themes = (Array.isArray(result?.themes) ? result.themes : []).filter((t) => t && typeof t === 'object');
  for (const theme of themes) {
    if (!theme.clusterId || (knownClusterIds && !knownClusterIds.has(theme.clusterId))) {
      if (theme.clusterId) console.log(chalk.yellow(`  Theme "${theme.id ?? theme.label}" named unknown cluster "${theme.clusterId}" — set to _unclustered`));
      theme.clusterId = '_unclustered';
    }
    if (!Array.isArray(theme.queries)) theme.queries = [];
    if (!Array.isArray(theme.dominantCompetitors)) theme.dominantCompetitors = [];
    if (!Array.isArray(theme.llmAngles)) theme.llmAngles = [];
    if (!theme.framingAnalysis || typeof theme.framingAnalysis !== 'object') {
      theme.framingAnalysis = { preserved: [], dropped: [], added: [], distorted: [] } as FramingAnalysis;
    }
    if (theme.priority !== 'high' && theme.priority !== 'medium') theme.priority = 'medium';
    if (!theme.id) theme.id = String(theme.label ?? 'theme').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    // Only competitors we actually track — the model sometimes names B2B expense tools.
    const known = new Set(competitors.map((c) => c.toLowerCase()));
    theme.dominantCompetitors = theme.dominantCompetitors.filter((c) => known.has(String(c).toLowerCase()));
  }

  return {
    generatedAt: new Date().toISOString(),
    scanDate: new Date().toISOString().split('T')[0],
    totalGapQueries: gapResults.length,
    themes,
    frameGaps,
  };
}
