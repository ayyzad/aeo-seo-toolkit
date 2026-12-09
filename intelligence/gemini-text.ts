import { GoogleGenAI } from '@google/genai';
import { getConfig } from '../shared/config.js';
import { extractGeminiCitations, resolveRedirect, type EngineAnswer } from './aeo/citations.js';

let _ai: GoogleGenAI | null = null;

function getAI(): GoogleGenAI {
  if (!_ai) {
    const { googleAI } = getConfig();
    _ai = new GoogleGenAI({ apiKey: googleAI.apiKey, httpOptions: { timeout: 120_000 } });
  }
  return _ai;
}

// `gemini-flash-latest` currently resolves to gemini-3.8-flash (verified
// 2026-09-08 via modelVersion). That is not proven to be the free-consumer
// default. Pin with AEO_GEMINI_MODEL so a silent alias roll cannot move the baseline.
const MODEL = process.env.AEO_GEMINI_MODEL || 'gemini-flash-latest';

/**
 * Query Gemini with Google Search grounding. Returns the answer text plus the
 * grounding citations (`groundingMetadata.groundingChunks`, resolved from
 * their redirect URIs) and the segment→source attributions. The text alone
 * never contains the sources, which is why every Gemini result used to be
 * recorded with zero citations.
 */
export async function askGeminiWithSearch(query: string): Promise<EngineAnswer> {
  const ai = getAI();

  const response = await ai.models.generateContent({
    model: MODEL,
    contents: query,
    config: {
      tools: [{ googleSearch: {} }],
    },
  });

  const { citations, attributions } = extractGeminiCitations(response);
  const resolved = new Map<string, string>();
  await Promise.all(
    citations.map(async (c) => {
      resolved.set(c.url, await resolveRedirect(c.url));
    }),
  );
  const final = citations.map((c) => {
    const url = resolved.get(c.url) ?? c.url;
    const host = (() => {
      try {
        return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
      } catch {
        return undefined;
      }
    })();
    return { ...c, url, domain: host && !host.includes('vertexaisearch') ? host : c.domain };
  });
  const remap = (u: string) => resolved.get(u) ?? u;

  return {
    text: response.text ?? '',
    citations: final,
    attributions: attributions.map((a) => ({ ...a, urls: a.urls.map(remap) })),
  };
}
