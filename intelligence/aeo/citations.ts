/**
 * Engine-agnostic citation extraction. Pure functions over the loosely typed
 * response shapes so they can be unit-tested without the SDKs.
 *
 * Before this, both engines returned text only and "citations" were whatever
 * markdown links a regex found in it: 174/174 Gemini results had none and
 * ChatGPT's `url_citation` annotations were ignored.
 */

export interface Citation {
  url: string;
  title?: string;
  /** Hostname without www. — from the URL, or the grounding title when the URL is a redirect. */
  domain?: string;
}

/** A span of answer text and the sources the engine attached to it. */
export interface Attribution {
  text: string;
  urls: string[];
}

export interface EngineAnswer {
  text: string;
  citations: Citation[];
  attributions: Attribution[];
}

export function hostnameOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return undefined;
  }
}

const REDIRECT_HOSTS = ['vertexaisearch.cloud.google.com'];

function looksLikeDomain(s: string | undefined): s is string {
  return !!s && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(s.trim()) && !/\s/.test(s);
}

/**
 * Gemini grounding: `candidates[0].groundingMetadata.groundingChunks[].web`
 * holds `{ uri, title }` where `uri` is usually a vertexaisearch redirect and
 * `title` is the source hostname. `groundingSupports[]` maps answer segments to
 * chunk indices.
 */
export function extractGeminiCitations(response: unknown): Pick<EngineAnswer, 'citations' | 'attributions'> {
  const candidate = (response as { candidates?: Array<Record<string, unknown>> })?.candidates?.[0];
  const meta = candidate?.groundingMetadata as
    | {
        groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
        groundingSupports?: Array<{ segment?: { text?: string }; groundingChunkIndices?: number[] }>;
      }
    | undefined;
  const chunks = meta?.groundingChunks ?? [];
  const citations: Citation[] = [];
  for (const chunk of chunks) {
    const uri = chunk.web?.uri;
    if (!uri) {
      citations.push({ url: '', title: chunk.web?.title });
      continue;
    }
    const host = hostnameOf(uri);
    const isRedirect = host ? REDIRECT_HOSTS.includes(host) : false;
    const title = chunk.web?.title;
    citations.push({
      url: uri,
      title,
      domain: isRedirect && looksLikeDomain(title) ? title.toLowerCase() : host,
    });
  }
  const attributions: Attribution[] = [];
  for (const support of meta?.groundingSupports ?? []) {
    const text = support.segment?.text?.trim();
    if (!text) continue;
    const urls = (support.groundingChunkIndices ?? [])
      .map((i) => citations[i]?.url)
      .filter((u): u is string => !!u);
    if (urls.length) attributions.push({ text: text.slice(0, 300), urls });
  }
  return { citations: citations.filter((c) => c.url), attributions };
}

function sentenceStart(text: string, at: number): number {
  const before = text.slice(0, at);
  const idx = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '), before.lastIndexOf('\n'));
  return idx === -1 ? 0 : idx + (before[idx] === '\n' ? 1 : 2);
}

function sentenceEnd(text: string, at: number): number {
  // A citation range usually ends right after the sentence's period — look from one char back.
  const re = /[.!?](?=\s|$)|\n/g;
  re.lastIndex = Math.max(0, at - 1);
  const m = re.exec(text);
  if (!m) return Math.min(text.length, at + 200);
  return m[0] === '\n' ? m.index : m.index + 1;
}

/**
 * OpenAI Responses API: `output[].content[].annotations[]` of type
 * `url_citation` carry `{ url, title, start_index, end_index }` into the text.
 */
export function extractOpenAIOutput(output: unknown): EngineAnswer {
  const items = Array.isArray(output) ? (output as Array<Record<string, unknown>>) : [];
  const textParts: string[] = [];
  const citations: Citation[] = [];
  const attributions: Attribution[] = [];
  for (const item of items) {
    if (item.type !== 'message') continue;
    for (const content of (item.content as Array<Record<string, unknown>>) ?? []) {
      if (content.type !== 'output_text') continue;
      const text = String(content.text ?? '');
      textParts.push(text);
      const annotations = (content.annotations as Array<Record<string, unknown>>) ?? [];
      const byUrl = new Map<string, Citation>();
      for (const a of annotations) {
        if (a.type !== 'url_citation' || typeof a.url !== 'string') continue;
        if (!byUrl.has(a.url)) {
          byUrl.set(a.url, { url: a.url, title: typeof a.title === 'string' ? a.title : undefined, domain: hostnameOf(a.url) });
        }
        const start = typeof a.start_index === 'number' ? a.start_index : -1;
        const end = typeof a.end_index === 'number' ? a.end_index : -1;
        if (start >= 0 && end > start) {
          // Expand to the containing sentence so the attribution reads on its own.
          const span = text.slice(sentenceStart(text, start), sentenceEnd(text, end)).trim();
          const existing = attributions.find((x) => x.text === span);
          if (existing) {
            if (!existing.urls.includes(a.url)) existing.urls.push(a.url);
          } else {
            attributions.push({ text: span.slice(0, 300), urls: [a.url] });
          }
        }
      }
      citations.push(...byUrl.values());
    }
  }
  return { text: textParts.join('\n'), citations, attributions };
}

/**
 * Anthropic Messages API with the web_search server tool. The answer is the
 * `text` blocks; each carries `citations[]` of type `web_search_result_location`
 * (`{ url, title, cited_text }`) for the sources it rests on. Those are the
 * citations — `web_search_tool_result` blocks list everything the search
 * returned, cited or not, and are only a fallback when no text block cites.
 */
export function extractClaudeOutput(content: unknown): EngineAnswer {
  const blocks = Array.isArray(content) ? (content as Array<Record<string, unknown>>) : [];
  const textParts: string[] = [];
  const byUrl = new Map<string, Citation>();
  const searched = new Map<string, Citation>();
  const attributions: Attribution[] = [];
  for (const block of blocks) {
    if (block.type === 'text') {
      const text = String(block.text ?? '');
      textParts.push(text);
      const cites = Array.isArray(block.citations) ? (block.citations as Array<Record<string, unknown>>) : [];
      const urls: string[] = [];
      for (const c of cites) {
        if (c.type !== 'web_search_result_location' || typeof c.url !== 'string' || !c.url) continue;
        if (!byUrl.has(c.url)) {
          byUrl.set(c.url, { url: c.url, title: typeof c.title === 'string' ? c.title : undefined, domain: hostnameOf(c.url) });
        }
        if (!urls.includes(c.url)) urls.push(c.url);
      }
      if (urls.length && text.trim()) attributions.push({ text: text.trim().slice(0, 300), urls });
    } else if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
      // A failed search returns an error object here, not a list.
      for (const r of block.content as Array<Record<string, unknown>>) {
        if (r.type !== 'web_search_result' || typeof r.url !== 'string') continue;
        if (!searched.has(r.url)) {
          searched.set(r.url, { url: r.url, title: typeof r.title === 'string' ? r.title : undefined, domain: hostnameOf(r.url) });
        }
      }
    }
  }
  const citations = byUrl.size > 0 ? [...byUrl.values()] : [...searched.values()];
  return { text: textParts.join(''), citations, attributions };
}

/**
 * Follow a redirect URL (Gemini's grounding URIs) to its destination without
 * downloading a body. Returns the input on any failure.
 */
export async function resolveRedirect(url: string, timeoutMs = 6000): Promise<string> {
  const host = hostnameOf(url);
  if (!host || !REDIRECT_HOSTS.includes(host)) return url;
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    try {
      const res = await fetch(current, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        current = new URL(location, current).toString();
        if (!REDIRECT_HOSTS.includes(hostnameOf(current) ?? '')) return current;
        continue;
      }
      return current === url ? url : current;
    } catch {
      return current === url ? url : current;
    }
  }
  return current;
}

/** URLs from markdown/plain text, one per hostname (first wins). */
export function extractInlineUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s)\]>"']+/g) || [];
  const seen = new Map<string, string>();
  for (const raw of matches) {
    const url = raw.replace(/[.,;:!?]+$/, '');
    const host = hostnameOf(url);
    if (host && !seen.has(host)) seen.set(host, url);
  }
  return [...seen.values()];
}
