/**
 * `npm run setup` asks for the domain only. The brand name and a one-line description are read off the
 * home page here (Firecrawl when its key is set, else a plain fetch), written into the site config, and
 * checked by the setup agent and the person in the facts review. Nothing here is a fact about the business
 * until someone has confirmed it.
 */

export interface PageMeta {
  siteName?: string;
  title?: string;
  description?: string;
}

export interface Inferred {
  brandName: string;
  about: string;
  /** Where the values came from, for the setup output: 'page' or 'domain' (nothing usable on the page). */
  from: 'page' | 'domain';
}

const ABOUT_PLACEHOLDER = (brand: string) => `TODO: one sentence on what ${brand} does and for whom (setup could not read it off the home page).`;

/** "brewline.example" -> "Brewline"; "my-shop.co.uk" -> "My Shop". */
export function nameFromDomain(domain: string): string {
  const stem = domain.replace(/^www\./, '').split('.')[0] ?? domain;
  return stem.split(/[-_]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ') || domain;
}

const clean = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Pick the brand name and description from a page's metadata. Pure: tested without the network. */
export function brandFromMeta(domain: string, meta: PageMeta): Inferred {
  const stem = squash(domain.replace(/^www\./, '').split('.')[0] ?? '');
  const fallback = nameFromDomain(domain);
  let brandName = clean(meta.siteName);
  if (!brandName || brandName.length > 40) {
    // Titles read "Brand | tagline", "Tagline – Brand" or "Brand: tagline": the segment that matches the domain wins.
    const parts = clean(meta.title).split(/\s+[|–—·:-]\s+|\s*[|–—·]\s*|:\s+/).map(clean).filter(Boolean);
    brandName = parts.find((p) => stem && (squash(p) === stem || squash(p).startsWith(stem) || stem.startsWith(squash(p)))) ?? '';
    if (!brandName && parts.length > 1) brandName = [...parts].sort((a, b) => a.length - b.length)[0]!;
    if (brandName.length > 40) brandName = '';
  }
  let about = clean(meta.description);
  // One sentence: the first that is long enough to say something.
  const first = about.match(/^.{20,}?[.!?](\s|$)/)?.[0];
  if (first) about = first.trim();
  if (about.length > 240) about = `${about.slice(0, 237).trimEnd()}…`;
  const fromPage = Boolean(brandName || about);
  brandName ||= fallback;
  return { brandName, about: about.length >= 20 ? about : ABOUT_PLACEHOLDER(brandName), from: fromPage ? 'page' : 'domain' };
}

/** Title, site name and description from raw HTML (the plain-fetch path). */
export function metaFromHtml(html: string): PageMeta {
  const attr = (re: RegExp) => {
    const m = html.match(re);
    return m ? decode(m[1] ?? m[2] ?? '') : undefined;
  };
  const meta = (key: string) =>
    attr(new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']*)["']|<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${key}["']`, 'i'));
  return {
    siteName: meta('og:site_name') ?? meta('application-name'),
    title: attr(/<title[^>]*>([^<]*)<\/title>/i) ?? meta('og:title'),
    description: meta('og:description') ?? meta('description'),
  };
}

const decode = (s: string) =>
  s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');

/** Reads the home page. Never throws: a site that cannot be read falls back to the domain. */
export async function inferBrand(domain: string, env: NodeJS.ProcessEnv = process.env): Promise<Inferred> {
  const url = `https://${domain}/`;
  try {
    if (env.FIRECRAWL_API_KEY) {
      const res = await fetch('https://api.firecrawl.dev/v2/scrape', {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.FIRECRAWL_API_KEY}`, 'Content-Type': 'application/json' },
        // One plain scrape (1 credit): the page metadata comes back with any format.
        body: JSON.stringify({ url, formats: ['markdown'], onlyMainContent: true }),
        signal: AbortSignal.timeout(60_000),
      });
      if (res.ok) {
        const m = ((await res.json()) as any)?.data?.metadata ?? {};
        const pick = (v: unknown) => (Array.isArray(v) ? v[0] : v) as string | undefined;
        return brandFromMeta(domain, { siteName: pick(m.ogSiteName), title: pick(m.title) ?? pick(m.ogTitle), description: pick(m.description) ?? pick(m.ogDescription) });
      }
    }
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; aeo-seo-toolkit setup)' }, signal: AbortSignal.timeout(20_000) });
    if (res.ok) return brandFromMeta(domain, metaFromHtml(await res.text()));
  } catch {
    /* unreachable site: fall through */
  }
  return brandFromMeta(domain, {});
}
