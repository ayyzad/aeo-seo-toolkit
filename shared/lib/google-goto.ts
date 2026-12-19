/**
 * Google's `google.com/goto?url=<token>` links.
 *
 * Since late 2026 every source in an AI Overview comes back as one of these,
 * with `google.com` as its domain, so "does this answer cite our site?" was
 * always no. The token is opaque, but `www.google.com` answers a GET with a 302
 * to the real page. A HEAD gets a 200 and no location, so it cannot be used.
 */

const GOTO_LINK = /https?:\/\/(?:www\.)?google\.com\/goto\?[^\s)\]>"']+/g;
const CONCURRENCY = 8;

export function isGoogleGoto(url: string): boolean {
  try {
    const u = new URL(url);
    return /^(www\.)?google\.com$/i.test(u.hostname) && u.pathname === '/goto';
  } catch {
    return false;
  }
}

/** A consent or "unusual traffic" page: Google talking, not the source. */
function isGoogleInterstitial(url: string): boolean {
  const { hostname, pathname } = new URL(url);
  return /^consent\.google\./i.test(hostname) || (/(^|\.)google\.com$/i.test(hostname) && pathname.startsWith('/sorry'));
}

/** Every distinct goto link in a piece of text. */
export function findGoogleGotoLinks(text: string): string[] {
  return [...new Set(text.match(GOTO_LINK) ?? [])];
}

/** The page behind one goto link, or null when Google does not say. */
export async function resolveGoogleGoto(
  url: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 8000,
): Promise<string | null> {
  let current = url.replace(/^https?:\/\/google\.com\//i, 'https://www.google.com/');
  for (let hop = 0; hop < 3; hop++) {
    try {
      const res = await fetchImpl(current, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      const location = res.headers.get('location');
      await res.body?.cancel();
      if (res.status < 300 || res.status >= 400 || !location) return null;
      current = new URL(location, current).toString();
    } catch {
      return null;
    }
    if (!isGoogleGoto(current)) return isGoogleInterstitial(current) ? null : current;
  }
  return null;
}

/** goto link → real URL, for the links that resolved. */
export async function resolveGoogleGotoLinks(
  urls: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<Map<string, string>> {
  const queue = [...new Set(urls)].filter(isGoogleGoto);
  const resolved = new Map<string, string>();
  const worker = async () => {
    for (let url = queue.shift(); url; url = queue.shift()) {
      const target = await resolveGoogleGoto(url, fetchImpl);
      if (target) resolved.set(url, target);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return resolved;
}
