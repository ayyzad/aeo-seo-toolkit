import { getConfig } from '../config.js';
import type { SerpData } from '../pipeline/types.js';

interface SerperResponse {
  organic?: Array<{
    title: string;
    link: string;
    snippet: string;
    position: number;
  }>;
  peopleAlsoAsk?: Array<{ question: string }>;
  relatedSearches?: Array<{ query: string }>;
}

export async function searchGoogle(query: string): Promise<SerpData> {
  const { serper } = getConfig();

  const response = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'X-API-KEY': serper.apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      q: query,
      num: 10,
    }),
  });

  if (!response.ok) {
    // Surface Serper's own message ("Not enough credits") instead of a bare 400.
    const body = await response.text().catch(() => '');
    let detail = '';
    try {
      detail = JSON.parse(body)?.message ?? '';
    } catch {
      detail = body.slice(0, 120);
    }
    throw new Error(`Serper API error: ${response.status} ${response.statusText}${detail ? ` — ${detail}` : ''}`);
  }

  const data: SerperResponse = await response.json();

  return {
    organic: (data.organic || []).map((r) => ({
      title: r.title,
      url: r.link,
      snippet: r.snippet,
      position: r.position,
    })),
    peopleAlsoAsk: (data.peopleAlsoAsk || []).map((p) => p.question),
    relatedSearches: (data.relatedSearches || []).map((s) => s.query),
  };
}

export async function searchGoogleNews(query: string): Promise<SerpData> {
  const { serper } = getConfig();

  const response = await fetch('https://google.serper.dev/news', {
    method: 'POST',
    headers: {
      'X-API-KEY': serper.apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      q: query,
      num: 10,
    }),
  });

  if (!response.ok) {
    throw new Error(`Serper News API error: ${response.status} ${response.statusText}`);
  }

  const data: any = await response.json();

  return {
    organic: (data.news || []).map((r: any, i: number) => ({
      title: r.title,
      url: r.link,
      snippet: r.snippet || '',
      position: i + 1,
    })),
    peopleAlsoAsk: [],
    relatedSearches: [],
  };
}

/**
 * Raw Serper payload for a query, including the SERP-feature blocks that
 * `searchGoogle` intentionally drops (answer box, AI overview, knowledge graph,
 * PAA). Used by `serp-check` to work out what is sitting above our result and
 * absorbing the click when we rank well but nobody clicks.
 *
 * Kept separate from `searchGoogle` so the pipeline's SerpData contract is unchanged.
 */
export interface RawSerpFeatures {
  organic: Array<{ title: string; url: string; snippet: string; position: number }>;
  answerBox: { title?: string; snippet?: string; link?: string } | null;
  aiOverview: { snippet?: string; sources?: string[] } | null;
  knowledgeGraph: { title?: string; type?: string } | null;
  peopleAlsoAsk: string[];
  /** feature block keys Serper returned, for anything not modelled above */
  featureKeys: string[];
}

export async function searchGoogleRaw(query: string): Promise<RawSerpFeatures> {
  const { serper } = getConfig();

  const response = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'X-API-KEY': serper.apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ q: query, num: 10 }),
  });

  if (!response.ok) {
    // Surface Serper's own message ("Not enough credits") instead of a bare 400.
    const body = await response.text().catch(() => '');
    let detail = '';
    try {
      detail = JSON.parse(body)?.message ?? '';
    } catch {
      detail = body.slice(0, 120);
    }
    throw new Error(`Serper API error: ${response.status} ${response.statusText}${detail ? ` — ${detail}` : ''}`);
  }

  const data: any = await response.json();

  // Serper has shipped AI Overviews under more than one key; accept either.
  const ai = data.aiOverview ?? data.answerBox?.aiOverview ?? null;

  return {
    organic: (data.organic || []).map((r: any) => ({
      title: r.title,
      url: r.link,
      snippet: r.snippet || '',
      position: r.position,
    })),
    answerBox: data.answerBox
      ? { title: data.answerBox.title, snippet: data.answerBox.snippet, link: data.answerBox.link }
      : null,
    aiOverview: ai
      ? {
          snippet: typeof ai === 'string' ? ai : ai.snippet ?? ai.text,
          sources: (ai.sources || ai.references || []).map((s: any) => s.link ?? s.url).filter(Boolean),
        }
      : null,
    knowledgeGraph: data.knowledgeGraph
      ? { title: data.knowledgeGraph.title, type: data.knowledgeGraph.type }
      : null,
    peopleAlsoAsk: (data.peopleAlsoAsk || []).map((p: any) => p.question).filter(Boolean),
    featureKeys: Object.keys(data).filter(
      k => !['searchParameters', 'organic', 'credits'].includes(k),
    ),
  };
}
