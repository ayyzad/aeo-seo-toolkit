/**
 * Recommended vs mentioned.
 *
 * A mention is a name in the answer; a recommendation is the answer presenting
 * the brand as a good choice for this asker. "Steamwell's pumps often fail after a
 * year" names Steamwell and recommends it to nobody, and "alternatives to
 * Steamwell" names Steamwell first without recommending it. The brand matcher can find
 * names; only a reader can tell a pick from a warning, so a cheap classifier
 * (recommend-classify.ts) reads each answer and returns the picks in order.
 * This file is the pure half, so report.ts and the tests can use it.
 */

import { findBrandMentions, type BrandMatcher } from './brands.js';

/** The X in "alternatives to X" / "instead of X" / "brands like X", lower-cased. */
export function alternativeSubjects(question: string): string[] {
  const out: string[] = [];
  const re = /(?:alternatives?\s+to|instead\s+of|replacements?\s+for|(?:apps?|tools?|sites?|brands?|products?)\s+like)\s+(?:the\s+)?([^?.,]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(question)) !== null) {
    for (const part of m[1].split(/\s+(?:and|or)\s+|,/i)) {
      const subject = part
        .replace(/\b(?:for|but|that|which|with|in|on)\b.*$/i, '')
        .replace(/\b(?:browser extensions?|apps?|tools?|brands?|products?)\b/gi, '')
        .trim()
        .toLowerCase();
      if (subject) out.push(subject);
    }
  }
  return out;
}

/**
 * Clean the classifier's list: map each name to its tracked brand (aliases,
 * word boundaries), drop the alternatives-to subject, drop duplicates.
 * Untracked names are kept as written — that is how new competitors surface.
 */
export function normalizeRecommended(raw: unknown, question: string, matchers: BrandMatcher[]): string[] {
  const list = Array.isArray(raw) ? raw : [];
  const subjects = alternativeSubjects(question);
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const written = item.trim();
    if (!written) continue;
    // Every alias of a brand counts; an ambiguous single word ("Cuppa") stands
    // on its own here because the classifier already decided it is a product.
    const hit = findBrandMentions(written, matchers, { assumeContext: true })[0];
    const name = hit ? hit.name : written;
    const lowerName = name.toLowerCase();
    const lowerWritten = written.toLowerCase();
    if (subjects.some((s) => s === lowerName || s === lowerWritten || lowerName.startsWith(s) || s.startsWith(lowerWritten))) continue;
    if (!out.some((x) => x.toLowerCase() === lowerName)) out.push(name);
  }
  return out;
}

/**
 * Brands picked in `minAnswers`+ answers that are not in the brand map. Counted
 * once per answer. Sorted by count, then name.
 */
export function untrackedRecommended(
  lists: Array<string[] | undefined>,
  trackedNames: string[],
  minAnswers = 2,
): Array<{ name: string; answers: number }> {
  const tracked = new Set(trackedNames.map((n) => n.toLowerCase()));
  const counts = new Map<string, { name: string; answers: number }>();
  for (const list of lists) {
    if (!list) continue;
    const seen = new Set<string>();
    for (const name of list) {
      const key = name.toLowerCase();
      if (tracked.has(key) || seen.has(key)) continue;
      seen.add(key);
      const entry = counts.get(key) ?? { name, answers: 0 };
      entry.answers++;
      counts.set(key, entry);
    }
  }
  return [...counts.values()]
    .filter((e) => e.answers >= minAnswers)
    .sort((a, b) => b.answers - a.answers || a.name.localeCompare(b.name));
}
