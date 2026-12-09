/**
 * Some sites must not name certain companies (a site's `neverName` list). These
 * are the pure pieces: finding a name in text, and the prompt rule that tells
 * the model not to write one.
 */

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A company the blog does not name. A plain string is from the site's own list and matches ignoring
 * case. An object is a competitor from the brand registry (never-name-list.ts): it matches as
 * written, so "Pour" or "Roast" never trips on the word, and its sites are never cited.
 */
export type NeverName = string | { name: string; exact: true; domains?: readonly string[] };
const nameOf = (n: NeverName): string => (typeof n === 'string' ? n : n.name);

/** The listed names that appear in `text` as whole words, in the list's spelling. */
export function namedCompanies(text: string, names: readonly NeverName[] = []): string[] {
  return names
    .filter((n) => {
      const pattern = escapeRegExp(nameOf(n).trim()).replace(/\s+/g, '\\s+');
      // \w-bounded, so "IRI" does not match "Iris" but does match inside a URL slug.
      return new RegExp(`(?<![A-Za-z0-9])${pattern}(?![A-Za-z0-9])`, typeof n === 'string' ? 'i' : '').test(text);
    })
    .map(nameOf);
}

/**
 * False when a source URL belongs to a listed company (its name in the address, or a registry
 * competitor's own site), so a citation never links to (and sends readers to) a company the blog
 * does not name.
 */
export function isCitable(url: string, names: readonly NeverName[] = []): boolean {
  let host = '';
  try {
    host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    /* not a URL: only the names are checked */
  }
  const theirSite = names.some((n) => typeof n !== 'string' && (n.domains ?? []).some((d) => host === d || host.endsWith(`.${d}`)));
  return !theirSite && namedCompanies(url, names.filter((n): n is string => typeof n === 'string')).length === 0;
}

/** Problems for the human rewrite: one line naming every listed company found. */
export function companyProblems(text: string, names: readonly NeverName[] = []): string[] {
  const found = namedCompanies(text, names);
  if (found.length === 0) return [];
  return [
    `The title, excerpt or body names ${found.join(', ')}. This blog does not name companies in the category. ` +
      'Describe them instead (for example "the big syndicated data providers") and keep any figure without attributing it.',
  ];
}

/** The rule placed in the brief, article and FAQ prompts; empty when the site has no list. */
export function neverNameRule(names: readonly NeverName[] = []): string {
  if (names.length === 0) return '';
  return `CRITICAL — Never name these companies or their products, anywhere (title, excerpt, headings, body, FAQ, link anchors): ${names.map(nameOf).join(', ')}.
When the topic is about them, describe the category by what it sells ("the big syndicated retail data providers", "panel-based measurement", "monthly dashboard tools"). Keep any price, contract size or fact from your sources, but do not attribute it to a named company.`;
}
