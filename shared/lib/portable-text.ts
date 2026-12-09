/**
 * Minimal Portable Text helpers shared by link patching, draft classification,
 * and anything else that needs to reason about a post body without rebuilding it.
 */

export interface PtSpan {
  _type: 'span';
  _key?: string;
  text: string;
  marks?: string[];
}

export interface PtBlock {
  _type: string;
  _key?: string;
  style?: string;
  children?: PtSpan[];
  markDefs?: Array<{ _type: string; _key: string; href?: string }>;
  [key: string]: unknown;
}

/** Join a Portable Text body into plain text for analysis (blocks separated by blank lines). */
export function portableTextToPlain(body: PtBlock[]): string {
  return (body || [])
    .filter((b) => b._type === 'block')
    .map((b) => (b.children || []).map((c) => c.text || '').join(''))
    .join('\n\n');
}

/** Unique link hrefs present in a body's markDefs. */
export function linkHrefs(body: PtBlock[]): string[] {
  const out = new Set<string>();
  for (const b of body || []) {
    for (const m of b.markDefs || []) {
      if (m._type === 'link' && m.href) out.add(m.href);
    }
  }
  return [...out];
}

/** True when any block already carries a link markDef to `href`. */
export function bodyHasLink(body: PtBlock[], href: string): boolean {
  return linkHrefs(body).includes(href);
}
