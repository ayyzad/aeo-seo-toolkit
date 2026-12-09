/**
 * Deterministic guards applied to generated article markdown.
 *
 * The writing stage is a language model, so link shape and link counts are
 * suggestions rather than guarantees. Prompt rules reduce the failure rate but
 * do not eliminate it: consecutive runs from an identical prompt have produced
 * both `/blog//blog/<slug>` paths and four links to a single source. These
 * helpers enforce the rules in code instead.
 */

/** Matches a markdown link, capturing a leading `!` so images can be skipped. */
const MARKDOWN_LINK = /(!?)\[([^\]]*)\]\(([^)\s]+)((?:\s+"[^"]*")?)\)/g;

/** Max links to any single URL before later occurrences are flattened to text. */
export const MAX_LINKS_PER_URL = 2;

/**
 * Collapse repeated `/blog/` prefixes on relative links.
 *
 * The brief stage asks Claude to populate `siblingContext[].slug`, and the
 * article stage templates it as `/blog/${slug}`. When the model returns a slug
 * that already carries the prefix the result is `/blog//blog/<slug>`, which
 * 404s. Only relative hrefs are touched, so an external URL containing `/blog/`
 * is left alone.
 */
export function normalizeInternalLinks(markdown: string): string {
  // Anchored on `](` + a leading slash, so an external URL containing /blog/
  // never matches.
  return markdown.replace(/\]\((?:\/blog\/)+/g, '](/blog/');
}

/**
 * Flatten links beyond `max` occurrences of the same URL, keeping the anchor
 * text as plain prose. Images are never counted or altered.
 *
 * Capping the fact bank limits how many facts a source contributes, not how
 * many times the writer links the URL it was given, so the ceiling has to be
 * applied to the finished markdown.
 */
export function capLinksPerUrl(markdown: string, max: number = MAX_LINKS_PER_URL): string {
  const seen = new Map<string, number>();

  return markdown.replace(
    MARKDOWN_LINK,
    (match, bang: string, text: string, href: string, title: string) => {
      if (bang) return match; // image, not a link

      const used = seen.get(href) ?? 0;
      seen.set(href, used + 1);

      return used < max ? match : text;
    },
  );
}

/** Apply every markdown link guard, in order. */
export function applyLinkHygiene(markdown: string): string {
  return capLinksPerUrl(normalizeInternalLinks(markdown));
}
