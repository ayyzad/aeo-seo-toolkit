/**
 * schema.org JSON-LD from a page's HTML: every node, flattened out of arrays and `@graph`.
 * Pure (no fetch), so the local and store checks can be tested on fixtures.
 */

export type JsonLdNode = Record<string, unknown> & { '@type'?: string | string[] };

export function jsonLdNodes(html: string): JsonLdNode[] {
  const out: JsonLdNode[] = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of html.matchAll(re)) {
    let data: unknown;
    try {
      data = JSON.parse(m[1]!.trim());
    } catch {
      continue; // a broken block is the site's problem, not a reason to stop reading the others
    }
    walk(data, out);
  }
  return out;
}

function walk(v: unknown, out: JsonLdNode[]) {
  if (Array.isArray(v)) return v.forEach((x) => walk(x, out));
  if (!v || typeof v !== 'object') return;
  const node = v as JsonLdNode;
  if (node['@type']) out.push(node);
  if (Array.isArray(node['@graph'])) walk(node['@graph'], out);
}

export const typesOf = (n: JsonLdNode): string[] => (Array.isArray(n['@type']) ? n['@type'] : n['@type'] ? [n['@type']] : []).map(String);

/** First value of a property that may be a value, an array, or an object with `@value`/`name`. */
export function first(v: unknown): unknown {
  return Array.isArray(v) ? v[0] : v;
}

export function text(v: unknown): string {
  const x = first(v);
  if (x == null) return '';
  if (typeof x === 'object') {
    const o = x as Record<string, unknown>;
    return text(o['@value'] ?? o.name ?? o.streetAddress ?? '');
  }
  return String(x).trim();
}

/** The visible text of a page: tags, scripts and styles removed, entities for spaces and ampersands decoded. */
export function visibleText(html: string): string {
  return html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}
