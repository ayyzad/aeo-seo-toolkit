/**
 * Adding links to prose someone else wrote, without changing a word of it.
 *
 * The model only proposes WHERE: an anchor phrase it copies from the text and
 * the target it should point at. Code finds that phrase and wraps it, so the
 * prose itself never passes through a model. Used on the human rewrite in
 * the pipeline and on live Portable Text by link-patch.
 */

import { askClaudeJson } from '../../shared/lib/anthropic.js';
import { anchorPattern } from './link-patch-helpers.js';

export interface LinkTargetRef {
  /** Where the link points: /blog/<slug>, a site path like /machines, or a URL. */
  url: string;
  title: string;
  /** How the target must be characterised when linked (see link-targets.json). */
  framing?: string;
}

export interface LinkInsertion {
  anchorText: string;
  /** One of the offered target urls. */
  target: string;
  reason: string;
}

export async function proposeLinkInsertions(
  plainText: string,
  targets: LinkTargetRef[],
  opts: { max?: number; rejectedAnchors?: string[] } = {},
): Promise<LinkInsertion[]> {
  const max = opts.max ?? 3;
  const rejected = opts.rejectedAnchors ?? [];
  const systemPrompt = `You are an SEO content editor. Identify up to ${max} natural places in an existing article to add a link to the targets offered.

Rules:
- Choose a short EXISTING phrase from the article body as the anchor (2-6 words), copied VERBATIM (same case and punctuation)
- Only link where the topic genuinely relates to the target
- Do not choose text from a heading, and do not choose a phrase that already contains a link
- Do not link the same target more than once
- Some targets carry a FRAMING note: only link them from text that is consistent with that framing, never from a passage that contradicts it
- Never suggest new or changed wording; you only pick existing phrases
- Return an empty array if no natural anchors exist
- Return valid JSON only`;

  const userPrompt = `Article body text:

---
${plainText.slice(0, 12000)}
---

Available link targets (title -> URL):
${targets.map((t) => `- "${t.title}" -> ${t.url}${t.framing ? `\n  FRAMING: ${t.framing}` : ''}`).join('\n')}
${
  rejected.length
    ? `\nThese phrases were proposed before but do NOT occur in the body. Do not reuse them — copy a phrase that appears exactly as written:\n${rejected.map((a) => `- "${a}"`).join('\n')}\n`
    : ''
}
For each link, return:
- anchorText: a short phrase copied EXACTLY from the article body to turn into the link
- target: the URL of the target, exactly as listed above
- reason: why this anchor fits this target

Return a JSON array of {anchorText, target, reason}.`;

  const result = await askClaudeJson<LinkInsertion[]>(systemPrompt, userPrompt, {
    maxTokens: 4096,
    temperature: 0.3,
  });
  return Array.isArray(result)
    ? result.filter((r) => r && typeof r.anchorText === 'string' && typeof r.target === 'string')
    : [];
}

/** Markdown links, images, inline code and bare URLs: text an anchor must never land inside. */
const PROTECTED = /!?\[[^\]]*\]\([^)]*\)|`[^`]*`|https?:\/\/\S+/g;

function mask(line: string): string {
  return line.replace(PROTECTED, (m) => '\u0000'.repeat(m.length));
}

const WORD = /[\p{L}\p{N}]/u;

function bounded(text: string, index: number, length: number): boolean {
  const before = text[index - 1];
  const after = text[index + length];
  return !(before && WORD.test(before)) && !(after && WORD.test(after));
}

function findInLine(masked: string, anchor: string, mode: 'exact' | 'tolerant'): { index: number; length: number } | null {
  if (mode === 'exact') {
    let from = 0;
    for (;;) {
      const i = masked.indexOf(anchor, from);
      if (i === -1) return null;
      if (bounded(masked, i, anchor.length)) return { index: i, length: anchor.length };
      from = i + 1;
    }
  }
  const pattern = anchorPattern(anchor);
  if (!pattern) return null;
  const re = new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`);
  for (let m = re.exec(masked); m; m = re.exec(masked)) {
    if (bounded(masked, m.index, m[0].length)) return { index: m.index, length: m[0].length };
    if (m[0].length === 0) re.lastIndex++;
  }
  return null;
}

/**
 * Wrap the first occurrence of `anchor` in body prose as `[anchor](url)`.
 * Headings, fenced code, existing links and images are never touched, and the
 * anchor keeps its original casing. Returns the new markdown, or null when the
 * phrase does not occur.
 */
export function linkAnchorInMarkdown(markdown: string, anchor: string, url: string): string | null {
  if (!anchor.trim()) return null;
  const lines = markdown.split('\n');
  for (const mode of ['exact', 'tolerant'] as const) {
    let fenced = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        continue;
      }
      if (fenced || /^\s*#/.test(line) || /^\s*\|/.test(line)) continue;
      const hit = findInLine(mask(line), anchor, mode);
      if (!hit) continue;
      const text = line.slice(hit.index, hit.index + hit.length);
      lines[i] = `${line.slice(0, hit.index)}[${text}](${url})${line.slice(hit.index + hit.length)}`;
      return lines.join('\n');
    }
  }
  return null;
}

/** True if the markdown already links to `url` (images excluded). */
export function markdownHasLink(markdown: string, url: string): boolean {
  const re = /(!?)\[[^\]]*\]\(([^)\s]+)/g;
  for (let m = re.exec(markdown); m; m = re.exec(markdown)) {
    if (!m[1] && m[2] === url) return true;
  }
  return false;
}

/** Prose the model reads when choosing anchors: link markup reduced to its text. */
export function markdownToPlain(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*#+\s*/gm, '');
}

/** Link text stripped to plain prose and whitespace collapsed, for word-for-word comparison. */
export function proseOnly(markdown: string): string {
  return markdownToPlain(markdown).replace(/\s+/g, ' ').trim();
}
