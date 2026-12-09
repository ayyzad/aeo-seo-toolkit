/**
 * Pure Markdown helpers for retroactive link patching.
 *
 * Kept separate from blog/commands/link-patch.ts (which runs on import) so they can be
 * unit-tested in isolation. These patch the post's existing Markdown body in place: only plain
 * text is ever wrapped in a link, so headings, code, images, tables and existing links are
 * preserved byte for byte.
 */

/**
 * Tolerant matcher for an anchor phrase: case-insensitive, any whitespace run,
 * straight/curly quotes and hyphen/dash variants interchangeable, trailing
 * punctuation ignored. Claude tends to paraphrase anchors by exactly these
 * details, which is why "verbatim only" rejected a third of its proposals.
 */
export function anchorPattern(anchor: string): RegExp | null {
  const trimmed = anchor.trim().replace(/[.,;:!?]+$/u, '');
  if (!trimmed) return null;
  const source = trimmed
    .split(/\s+/u)
    .map((word) =>
      word
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/['’‘]/g, "['’‘]")
        .replace(/["“”]/g, '["“”]')
        .replace(/[-–—]/g, '[-–—]'),
    )
    .join('\\s+');
  return new RegExp(source, 'iu');
}

/**
 * Locate `anchor` inside `text`. Exact substring first; tolerant pattern second.
 * Returns the span of the ORIGINAL text so the linked words keep their casing
 * and punctuation.
 */
export function findAnchor(
  text: string,
  anchor: string,
  mode: 'exact' | 'tolerant' = 'tolerant',
): { index: number; length: number } | null {
  if (!anchor || !text) return null;
  const exact = text.indexOf(anchor);
  if (exact !== -1) return { index: exact, length: anchor.length };
  if (mode === 'exact') return null;
  const re = anchorPattern(anchor);
  if (!re) return null;
  const m = re.exec(text);
  return m ? { index: m.index, length: m[0].length } : null;
}

/** Words too generic to carry a link on their own. */
const ANCHOR_STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'for', 'to', 'of', 'in', 'on', 'with', 'your', 'you', 'is', 'are',
  'best', 'top', 'how', 'what', 'why', 'guide', 'complete', '2024', '2025', '2026',
  // Prepositions and pronouns: leaving these out produced "into machines" as an
  // anchor, which is a link a reader learns nothing from.
  'into', 'from', 'by', 'at', 'as', 'that', 'this', 'it', 'its', 'their', 'our', 'we', 'us',
  'about', 'over', 'under', 'per', 'via', 'no', 'not', 'without', 'more', 'less', 'than',
]);

/**
 * Anchor candidates derived from a link target's own title, longest first.
 *
 * The model paraphrases: asked for a verbatim phrase it returns things like
 * "steamwell alternatives that offer different trade-offs", which appears
 * nowhere in the body, and the hub then links to nothing. These candidates are
 * generated from the target itself, so whatever matches is real text.
 */
export function anchorCandidates(title: string, maxWords = 6): string[] {
  const words = title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return [];

  const out: string[] = [];
  for (let size = Math.min(maxWords, words.length); size >= 2; size--) {
    for (let i = 0; i + size <= words.length; i++) {
      const gram = words.slice(i, i + size);
      // A phrase that starts or ends on filler reads badly as a link.
      if (ANCHOR_STOPWORDS.has(gram[0]) || ANCHOR_STOPWORDS.has(gram[gram.length - 1])) continue;
      if (gram.every((w) => ANCHOR_STOPWORDS.has(w))) continue;
      out.push(gram.join(' '));
    }
  }
  return [...new Set(out)];
}

/** Inline Markdown links, not images: `[text](href "title")`. */
const MD_LINK = /(?<!!)\[([^\]]*)\]\(((?:[^()\s]|\([^()]*\))+)(?:\s+"[^"]*")?\)/g;

/** Spans of a line that must never be linked into: images, links, inline code, HTML tags, bare URLs. */
const PROTECTED = /!?\[[^\]]*\]\((?:[^()\s]|\([^()]*\))+(?:\s+"[^"]*")?\)|`[^`]*`|<[^>\n]+>|\bhttps?:\/\/\S+/g;

const cleanHref = (href: string) => href.trim().replace(/^[(<]+/, '').replace(/[)>]+$/, '').replace(/\/$/, '');

/** True when the body already links to `href` (a trailing slash does not matter). */
export function bodyHasLink(markdown: string, href: string): boolean {
  const want = cleanHref(href);
  for (const m of markdown.matchAll(MD_LINK)) {
    if (cleanHref(m[2]) === want) return true;
  }
  return false;
}

/**
 * The body as plain prose for the model to read: no code, images or tables, link syntax reduced
 * to its text, headings and list items kept as lines, blocks separated by blank lines.
 */
export function markdownToPlain(markdown: string): string {
  const out: string[] = [];
  let inFence = false;
  for (const raw of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const line = raw.trim();
    if (!line) {
      if (out.length && out[out.length - 1] !== '') out.push('');
      continue;
    }
    if (line.startsWith('|') || /^!\[[^\]]*\]\([^)]*\)$/.test(line)) continue;
    out.push(
      line
        .replace(/^#{1,6}\s+/, '')
        .replace(/^>\s?/, '')
        .replace(/^(?:[-*+]|\d+\.)\s+/, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(MD_LINK, '$1')
        .replace(/(\*\*|__|~~|`)/g, '')
        .replace(/(^|\s)[*_](\S[^*_]*\S|\S)[*_](?=\s|[.,;:!?]|$)/g, '$1$2'),
    );
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Plain-text segments of a line, with their offsets, between protected spans. */
function plainSegments(line: string): { start: number; text: string }[] {
  const segs: { start: number; text: string }[] = [];
  let last = 0;
  for (const m of line.matchAll(PROTECTED)) {
    if (m.index! > last) segs.push({ start: last, text: line.slice(last, m.index) });
    last = m.index! + m[0].length;
  }
  if (last < line.length) segs.push({ start: last, text: line.slice(last) });
  return segs;
}

/**
 * Add an internal link to an anchor phrase in a Markdown body. Prefers an exact match anywhere in
 * the body; falls back to a tolerant match (see `anchorPattern`). Only plain prose is a
 * candidate: heading lines, fenced code, tables, image lines, existing links, inline code, HTML
 * and bare URLs are skipped. The matched words keep their casing and punctuation and become the
 * link text. Returns the new body and whether a link was applied.
 */
export function linkAnchorInMarkdown(
  markdown: string,
  anchor: string,
  url: string,
): { body: string; linked: boolean } {
  if (!anchor) return { body: markdown, linked: false };
  const lines = markdown.split('\n');
  const eligible: boolean[] = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      eligible.push(false);
      continue;
    }
    eligible.push(!inFence && !/^\s{0,3}#{1,6}\s/.test(line) && !line.trimStart().startsWith('|') && line.trim() !== '');
  }

  for (const mode of ['exact', 'tolerant'] as const) {
    for (let i = 0; i < lines.length; i++) {
      if (!eligible[i]) continue;
      for (const seg of plainSegments(lines[i])) {
        const hit = findAnchor(seg.text, anchor, mode);
        if (!hit) continue;
        const at = seg.start + hit.index;
        const matched = lines[i].slice(at, at + hit.length);
        if (/[\[\]]/.test(matched)) continue;
        lines[i] = `${lines[i].slice(0, at)}[${matched}](${url})${lines[i].slice(at + hit.length)}`;
        return { body: lines.join('\n'), linked: true };
      }
    }
  }
  return { body: markdown, linked: false };
}
