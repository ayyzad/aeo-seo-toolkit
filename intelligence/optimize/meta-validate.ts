/**
 * Validation for model-written title / meta description proposals.
 *
 * optimize-meta puts scraped SERP titles and snippets into a prompt and writes the model's answer
 * back to a post. Scraped text is untrusted, so the answer is treated as untrusted too: nothing
 * reaches the content store until it passes through here.
 *
 * Rules: strip HTML, URLs and control characters; collapse whitespace; reject (never truncate)
 * anything outside the length limits; reject empty values and values that match what the post
 * already has.
 */

/** Hard length limits in characters. The prompt asks for less (title <= 60, description 120-155). */
export const META_LIMITS = {
  title: { min: 10, max: 70 },
  excerpt: { min: 70, max: 170 },
} as const;

export type MetaField = keyof typeof META_LIMITS;

export interface MetaRejection {
  field: MetaField;
  reason: string;
}

export interface ValidatedProposal {
  title: string | null;
  excerpt: string | null;
  rejections: MetaRejection[];
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = new RegExp('[\\u0000-\\u0008\\u000B-\\u001F\\u007F-\\u009F\\u200B-\\u200F\\u2028-\\u202E\\u2066-\\u2069\\uFEFF]', 'g');
const ANSI = /\u001B\[[0-9;?]*[ -/]*[@-~]/g;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const HTML_BLOCK = /<(script|style)\b[\s\S]*?<\/\1\s*>/gi;
const HTML_TAG = /<\/?[A-Za-z][^>]*>/g;
const URL_LIKE = /\b(?:https?:\/\/|ftp:\/\/|www\.)[^\s<>"')\]]+/gi;
const MD_LINK = /\[([^\]]*)\]\([^)]*\)/g;

/**
 * Make untrusted text safe to log, prompt with or store: no ANSI escapes or control characters,
 * no HTML, no URLs, single-spaced. Returns '' when nothing is left.
 */
export function cleanMetaText(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(ANSI, '')
    .replace(HTML_COMMENT, ' ')
    .replace(HTML_BLOCK, ' ')
    .replace(HTML_TAG, ' ')
    .replace(MD_LINK, '$1')
    .replace(URL_LIKE, ' ')
    .replace(/[<>]/g, ' ')
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();
}

/** A scraped snippet, cleaned and capped for use inside a prompt. */
export function cleanSerpText(input: unknown, maxChars = 300): string {
  const text = cleanMetaText(input);
  return text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function validateField(
  field: MetaField,
  proposed: unknown,
  current: string | null | undefined,
): { value: string | null; rejection?: MetaRejection } {
  if (proposed === null || proposed === undefined) return { value: null };
  if (typeof proposed !== 'string') return { value: null, rejection: { field, reason: 'not a string' } };
  if (proposed.trim() === '') return { value: null }; // "no change", same as null

  const cleaned = cleanMetaText(proposed);
  const { min, max } = META_LIMITS[field];
  const reject = (reason: string) => ({ value: null, rejection: { field, reason } });

  if (!cleaned) return reject('empty after removing HTML and URLs');
  if (cleaned.length < min) return reject(`too short (${cleaned.length} < ${min} characters)`);
  if (cleaned.length > max) return reject(`too long (${cleaned.length} > ${max} characters)`);
  if (current && same(cleaned, cleanMetaText(current))) return reject('unchanged from the current value');
  return { value: cleaned };
}

/**
 * Validate a proposed title and meta description against the post's current values.
 * Fields that fail come back `null` with a rejection note; the rest are cleaned.
 */
export function validateMetaProposal(
  proposal: { newTitle?: unknown; newExcerpt?: unknown },
  current: { title?: string | null; excerpt?: string | null },
): ValidatedProposal {
  const t = validateField('title', proposal.newTitle, current.title);
  const e = validateField('excerpt', proposal.newExcerpt, current.excerpt);
  return {
    title: t.value,
    excerpt: e.value,
    rejections: [t.rejection, e.rejection].filter((r): r is MetaRejection => Boolean(r)),
  };
}

const CLASSIFICATIONS = ['intent-match', 'partial-match', 'intent-mismatch'] as const;
const RECOMMENDATIONS = ['rewrite-meta', 'rewrite-excerpt', 'rewrite-article', 'retarget-keywords', 'no-action'] as const;

/**
 * Coerce a raw model answer into the shape the command expects: enums are checked (anything
 * unknown becomes `partial-match` / `no-action`), prose fields are cleaned for display, and the
 * title / description proposals go through `validateMetaProposal`.
 */
export function sanitizeAnalysis(
  raw: Record<string, unknown> | null | undefined,
  current: { title?: string | null; excerpt?: string | null },
) {
  const r = raw ?? {};
  const classification = (CLASSIFICATIONS as readonly string[]).includes(r.classification as string)
    ? (r.classification as (typeof CLASSIFICATIONS)[number])
    : 'partial-match';
  const recommendation = (RECOMMENDATIONS as readonly string[]).includes(r.recommendation as string)
    ? (r.recommendation as (typeof RECOMMENDATIONS)[number])
    : 'no-action';
  const proposal = validateMetaProposal({ newTitle: r.newTitle, newExcerpt: r.newExcerpt }, current);
  const keywords = Array.isArray(r.suggestedKeywords)
    ? r.suggestedKeywords.map((k) => cleanMetaText(k)).filter((k) => k && k.length <= 80).slice(0, 5)
    : [];
  return {
    analysis: {
      classification,
      searcherWants: cleanMetaText(r.searcherWants),
      articleDelivers: cleanMetaText(r.articleDelivers),
      recommendation,
      newTitle: proposal.title,
      newExcerpt: proposal.excerpt,
      suggestedKeywords: keywords.length ? keywords : null,
      reasoning: cleanMetaText(r.reasoning),
    },
    rejections: proposal.rejections,
  };
}
