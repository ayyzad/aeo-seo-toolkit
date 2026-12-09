/**
 * Canonical ID rules for the SEO measurement domain.
 *
 * Stable keys so GSC, GA4, Sanity, and cluster registry all refer to the same objects.
 * Never treat raw GSC URLs and GA4 paths as interchangeable without normalizing first.
 */

/** Site id as used in sites/ registry (e.g. example-site). */
export type SiteId = string;

/**
 * Blog post identity key: lowercase slug without leading/trailing slashes.
 * Example: "best-steamwell-alternatives-espresso-machines-under-500"
 */
export type PageId = string;

/**
 * Normalized search query key: lowercased, collapsed whitespace.
 * Used for dedupe / maps — keep original text on SearchQuery.text.
 */
export type QueryId = string;

/**
 * Metric window key: `{startDate}_{endDate}` in yyyy-mm-dd (inclusive calendar days).
 * Example: "2026-07-06_2026-08-03"
 */
export type WindowId = string;

/**
 * Opportunity key: `{pageId}:{type}:{windowId}`
 */
export type OpportunityId = string;

/** yyyy-mm-dd */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Normalize a blog slug or path fragment into a PageId.
 * Accepts: "My-Slug", "/blog/my-slug/", full URLs with /blog/.
 */
export function pageIdFromSlug(slug: string): PageId {
  let s = slug.trim();
  if (!s) return '';

  // Full URL → path
  if (/^https?:\/\//i.test(s)) {
    try {
      s = new URL(s).pathname;
    } catch {
      /* keep s */
    }
  }

  s = s.split('?')[0].split('#')[0];
  s = s.replace(/\/+/g, '/');

  if (s.includes('/blog/')) {
    s = s.split('/blog/').pop() || '';
  }

  s = s.replace(/^\/+|\/+$/g, '');
  return s.toLowerCase();
}

/**
 * Extract PageId from a GSC page URL or GA4 landing path.
 * Returns "" if not a blog path (unless allowNonBlog and we have a path slug).
 */
export function pageIdFromUrlOrPath(urlOrPath: string, opts?: { blogOnly?: boolean }): PageId {
  const blogOnly = opts?.blogOnly ?? true;
  const id = pageIdFromSlug(urlOrPath);
  if (!id) return '';

  // If original had no /blog/ and blogOnly, only accept pure slugs (no extra path junk)
  if (blogOnly) {
    const lower = urlOrPath.toLowerCase();
    const looksBlog =
      lower.includes('/blog/') ||
      (!lower.includes('/') && !/^https?:/i.test(urlOrPath));
    // path like /token with no blog → empty
    if (!looksBlog && lower.startsWith('/') && !lower.includes('/blog/')) {
      return '';
    }
    if (!looksBlog && /^https?:/i.test(urlOrPath) && !lower.includes('/blog/')) {
      return '';
    }
  }
  return id;
}

/** Canonical site path for a blog page (no domain, no trailing slash). */
export function blogPathFromPageId(pageId: PageId): string {
  const id = pageIdFromSlug(pageId);
  if (!id) return '';
  return `/blog/${id}`;
}

/** Absolute blog URL when site domain is known. */
export function blogUrlFromPageId(pageId: PageId, domain: string): string {
  const path = blogPathFromPageId(pageId);
  if (!path) return '';
  const host = domain.replace(/^https?:\/\//, '').replace(/\/$/, '');
  return `https://${host}${path}`;
}

/**
 * Normalize query text for QueryId (identity only).
 */
export function queryIdFromText(query: string): QueryId {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Build WindowId from inclusive yyyy-mm-dd bounds.
 */
export function windowIdFromRange(startDate: string, endDate: string): WindowId {
  if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate)) {
    throw new Error(`Invalid window dates: ${startDate} .. ${endDate} (expected yyyy-mm-dd)`);
  }
  if (startDate > endDate) {
    throw new Error(`Window start after end: ${startDate} > ${endDate}`);
  }
  return `${startDate}_${endDate}`;
}

export function parseWindowId(windowId: WindowId): { startDate: string; endDate: string } {
  const [startDate, endDate] = windowId.split('_');
  if (!startDate || !endDate || !DATE_RE.test(startDate) || !DATE_RE.test(endDate)) {
    throw new Error(`Invalid WindowId: ${windowId}`);
  }
  return { startDate, endDate };
}

export function opportunityIdOf(
  pageId: PageId,
  type: string,
  windowId: WindowId,
): OpportunityId {
  const pid = pageIdFromSlug(pageId);
  return `${pid}:${type}:${windowId}`;
}

/**
 * Canonical site path for any URL or path: scheme and host (including www),
 * query string, fragment and trailing slash removed, lowercased; '/' for the
 * homepage. GSC reports www/apex, `?srsltid=` and `#fragment` variants of one
 * page as separate rows — this is the key they are merged on.
 */
export function canonicalPagePath(urlOrPath: string): string {
  let s = (urlOrPath || '').trim();
  if (/^https?:\/\//i.test(s)) {
    try {
      s = new URL(s).pathname;
    } catch {
      /* keep as-is */
    }
  }
  s = s.split('?')[0].split('#')[0].replace(/\/+/g, '/').replace(/\/+$/, '');
  if (!s.startsWith('/')) s = `/${s}`;
  return s.toLowerCase() || '/';
}

/**
 * RE2 pattern for GSC's `includingRegex` page filter that matches every
 * variant of one page (www/apex, http/https, case, ?query, #fragment) and
 * nothing else. `contains` would also match longer slugs that share the prefix.
 */
export function pageMatchRegex(urlOrPath: string, domain?: string): string {
  let host = domain ?? '';
  if (/^https?:\/\//i.test(urlOrPath)) {
    try {
      host = new URL(urlOrPath).hostname;
    } catch {
      /* keep domain */
    }
  }
  host = host.replace(/^www\./i, '');
  const path = canonicalPagePath(urlOrPath);
  const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hostPart = host ? `(?:www\\.)?${esc(host)}` : '[^/]+';
  const pathPart = path === '/' ? '/?' : `${esc(path)}/?`;
  return `(?i)^https?://${hostPart}${pathPart}(?:[?#]|$)`;
}
