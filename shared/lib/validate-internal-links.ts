/**
 * Publish-time validation of internal /blog/ links in Portable Text.
 *
 * The article and brand-insert stages weave internal links using slugs the model
 * writes out itself, and a guessed slug is not guaranteed to exist: apostrophes
 * come back as "-" where generateSlug drops them ("don-t" vs "dont"), years go
 * stale, words get elided. Left unchecked those publish as broken links — the
 * first link audit found nine of them, all this class.
 *
 * This validates every /blog/ href against the set of slugs that actually exist:
 *   1. exact match             → untouched
 *   2. unique hyphen-stripped match → href rewritten (catches the apostrophe class
 *      deterministically: "what-apps-don-t-tell-you" ≡ "what-apps-dont-tell-you")
 *   3. anything else           → link stripped, span text kept — a plain phrase is
 *      strictly better than a 404
 *
 * Non-blog hrefs (external, /token, /faq, …) pass through untouched; link-targets
 * are hand-maintained and out of scope here.
 */

interface PtSpan {
  _type: string;
  marks?: string[];
  [key: string]: unknown;
}

interface PtBlock {
  _type: string;
  markDefs?: Array<{ _type: string; _key: string; href?: string; [key: string]: unknown }>;
  children?: PtSpan[];
  [key: string]: unknown;
}

export interface InternalLinkValidation {
  body: PtBlock[];
  /** hrefs rewritten to the real slug: [guessed, actual] */
  fixed: Array<{ from: string; to: string }>;
  /** guessed slugs with no resolvable target; link removed, text kept */
  stripped: string[];
}

/**
 * Strip wrappers the model sometimes leaves around a URL. Malformed markdown like
 * `[anchor]((/blog/x))` parses into an href of literally `(/blog/x)` — without
 * cleaning, that reads as "not a blog link" and broken garbage sails through.
 */
function cleanHref(href: string): string {
  return href.trim().replace(/^[(<]+/, '').replace(/[)>]+$/, '');
}

/** Slug from a /blog/ href (relative or same-site absolute); null for anything else. */
function blogSlug(href: string, siteDomain?: string): string | null {
  let path = cleanHref(href);
  if (/^https?:\/\//i.test(path)) {
    if (!siteDomain || !path.includes(siteDomain)) return null;
    path = path.replace(/^https?:\/\/[^/]+/, '');
  }
  path = path.replace(/[?#].*$/, '').replace(/\/$/, '');
  return path.startsWith('/blog/') ? path.slice('/blog/'.length) || null : null;
}

/** Collapse hyphens so apostrophe-mangled variants of the same title compare equal. */
const normalize = (slug: string) => slug.toLowerCase().replace(/-/g, '');

export function validateInternalLinks(
  body: PtBlock[],
  knownSlugs: Iterable<string>,
  opts: { siteDomain?: string } = {},
): InternalLinkValidation {
  const known = new Set<string>();
  const byNormalized = new Map<string, string[]>();
  for (const slug of knownSlugs) {
    known.add(slug);
    const n = normalize(slug);
    byNormalized.set(n, [...(byNormalized.get(n) ?? []), slug]);
  }

  const fixed: InternalLinkValidation['fixed'] = [];
  const stripped: string[] = [];

  const outBody = body.map((block) => {
    if (!block.markDefs?.length) return block;

    const dropKeys = new Set<string>();
    let touched = false;

    const markDefs = block.markDefs
      .map((md) => {
        if (md._type !== 'link' || !md.href) return md;
        const slug = blogSlug(md.href, opts.siteDomain);
        if (!slug) return md;
        if (known.has(slug)) {
          // Valid target, but repair the href itself if wrappers corrupted it.
          if (cleanHref(md.href) !== md.href) {
            fixed.push({ from: md.href, to: `/blog/${slug}` });
            touched = true;
            return { ...md, href: `/blog/${slug}` };
          }
          return md;
        }

        // Only accept an unambiguous normalized match — two real slugs collapsing
        // to the same normalized form means we cannot know which was meant.
        const candidates = byNormalized.get(normalize(slug)) ?? [];
        if (candidates.length === 1) {
          fixed.push({ from: slug, to: candidates[0] });
          touched = true;
          return { ...md, href: `/blog/${candidates[0]}` };
        }

        stripped.push(slug);
        dropKeys.add(md._key);
        touched = true;
        return null;
      })
      .filter((md): md is NonNullable<typeof md> => md !== null);

    if (!touched) return block;

    const children = (block.children ?? []).map((span) =>
      span.marks?.some((m) => dropKeys.has(m))
        ? { ...span, marks: span.marks.filter((m) => !dropKeys.has(m)) }
        : span,
    );

    return { ...block, markDefs, children };
  });

  return { body: outBody, fixed, stripped };
}

/**
 * The same validation for a Markdown body, for stores that keep Markdown (and for drafts that
 * never pass through Portable Text). Inline links `[text](/blog/slug)` are checked the same way;
 * a link with no resolvable target loses its URL and keeps its text. Fenced code is left alone.
 */
export function validateInternalLinksMarkdown(
  markdown: string,
  knownSlugs: Iterable<string>,
  opts: { siteDomain?: string } = {},
): { body: string; fixed: InternalLinkValidation['fixed']; stripped: string[] } {
  const known = new Set<string>();
  const byNormalized = new Map<string, string[]>();
  for (const slug of knownSlugs) {
    known.add(slug);
    const n = normalize(slug);
    byNormalized.set(n, [...(byNormalized.get(n) ?? []), slug]);
  }
  const fixed: InternalLinkValidation['fixed'] = [];
  const stripped: string[] = [];

  const LINK = /(?<!!)\[([^\]]*)\]\(((?:[^()\s]|\([^()]*\))+)((?:\s+"[^"]*")?)\)/g;
  const fixSegment = (text: string) =>
    text.replace(LINK, (whole, label: string, href: string, title: string) => {
      const slug = blogSlug(href, opts.siteDomain);
      if (!slug) return whole;
      if (known.has(slug)) {
        if (cleanHref(href) !== href) {
          fixed.push({ from: href, to: `/blog/${slug}` });
          return `[${label}](/blog/${slug}${title})`;
        }
        return whole;
      }
      const candidates = byNormalized.get(normalize(slug)) ?? [];
      if (candidates.length === 1) {
        fixed.push({ from: slug, to: candidates[0] });
        return `[${label}](/blog/${candidates[0]}${title})`;
      }
      stripped.push(slug);
      return label;
    });

  // Even-indexed pieces are prose, odd-indexed are fenced code.
  const parts = markdown.split(/(^```[^\n]*\n[\s\S]*?^```[^\n]*$)/m);
  const body = parts.map((p, i) => (i % 2 === 0 ? fixSegment(p) : p)).join('');
  return { body, fixed, stripped };
}
