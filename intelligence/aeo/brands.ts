/**
 * Brand and competitor detection in answer-engine text.
 *
 * Plain substring matching produced both kinds of error: "The Grindhouse: a
 * cult cinema retrospective" counted as a Grindhouse mention, "Steamwell"
 * without its suffix was missed, and "Steamwell (Whirlco)" could never match.
 * This matcher uses word boundaries, the alias list from
 * ontology/maps/brands.json, and, for names that are also ordinary words,
 * requires context words nearby (configurable per brand).
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getSiteDir } from '../../shared/sites/registry.js';

/**
 * Another company that shares the brand's name. A brand mention in a sentence
 * that also carries one of its terms or domains is that company, not us.
 */
export interface ConfusableEntity {
  name: string;
  domains?: string[];
  terms?: string[];
}

export interface BrandSpec {
  name: string;
  role: 'own' | 'competitor';
  aliases: string[];
  domains: string[];
  /** Own brand only: same-name companies (a coffee brand vs a film studio with the same name). */
  notConfusedWith?: ConfusableEntity[];
  /** Own brand only: retired domains of ours. Never an own citation; citing one is flagged. */
  legacyDomains?: string[];
  /**
   * Words in this brand's aliases that are also ordinary words (e.g. "cuppa").
   * An alias starting with one needs context words nearby (single word) or a
   * capitalised proper-noun form (multi-word) before it counts as a mention.
   */
  ambiguousWords?: string[];
  /**
   * Context words that make an ambiguous name a real mention when they appear
   * nearby (e.g. "espresso", "grinder"). Defaults to generic shopping words.
   */
  contextWords?: string[];
}

interface AliasMatcher {
  alias: string;
  re: RegExp;
  /** Single ordinary word: needs context words or another brand nearby. */
  needsContext: boolean;
  /**
   * Multi-word alias starting with an ordinary word ("drip coffee club"):
   * must appear as a proper noun. "We drip coffee club-style over ice" has
   * coffee context words around it and is still not a mention.
   */
  needsCapital: boolean;
}

export interface BrandMatcher {
  spec: BrandSpec;
  aliases: AliasMatcher[];
  /** Context words that confirm an ambiguous single-word alias. */
  context: RegExp;
}

export interface BrandMatch {
  name: string;
  role: 'own' | 'competitor';
  index: number;
  length: number;
  alias: string;
}

/** Generic shopping words used when a brand does not list its own context words. */
const DEFAULT_CONTEXT_WORDS = [
  'brand', 'brands', 'product', 'products', 'price', 'prices', 'pricing', 'review', 'reviews', 'buy', 'buying',
  'shop', 'store', 'compare', 'versus', 'alternative', 'alternatives', 'best', 'top', 'recommended', 'company',
];

function contextRegex(words: string[] | undefined): RegExp {
  const list = words?.length ? words : DEFAULT_CONTEXT_WORDS;
  return new RegExp(`\\b(?:${list.map(escapeRe).join('|')})(?:s|es)?\\b`, 'i');
}

const CONTEXT_RADIUS = 60;
const BRAND_RADIUS = 80;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function aliasRegex(alias: string): RegExp {
  const words = alias.trim().split(/\s+/).map(escapeRe);
  // Allow a plural on the last word: "Steamwells", "Drip Coffee Clubs".
  words[words.length - 1] = `${words[words.length - 1]}s?`;
  const body = words.join('[\\s-]+');
  return new RegExp(`(?<![A-Za-z0-9])${body}(?![A-Za-z0-9])`, 'gi');
}

export function buildBrandMatcher(spec: BrandSpec): BrandMatcher {
  const ambiguous = new Set((spec.ambiguousWords ?? []).map((w) => w.toLowerCase()));
  const aliases = [...new Set([...spec.aliases, spec.name].map((a) => a.trim()).filter(Boolean))].map((alias) => {
    const tokens = alias.toLowerCase().split(/\s+/);
    const firstAmbiguous = ambiguous.has(tokens[0]);
    return {
      alias,
      re: aliasRegex(alias),
      needsContext: tokens.length === 1 && firstAmbiguous,
      needsCapital: tokens.length > 1 && firstAmbiguous,
    };
  });
  // Longer aliases first so "cuppa & co" wins over "cuppa" at the same position.
  aliases.sort((a, b) => b.alias.length - a.alias.length);
  return { spec, aliases, context: contextRegex(spec.contextWords) };
}

function hasContext(text: string, index: number, length: number, context: RegExp): boolean {
  const from = Math.max(0, index - CONTEXT_RADIUS);
  const to = Math.min(text.length, index + length + CONTEXT_RADIUS);
  const around = text.slice(from, index) + ' ' + text.slice(index + length, to);
  return context.test(around);
}

/**
 * Every brand mention in `text`, with position, de-duplicated per position.
 * `assumeContext`: treat ambiguous single-word names as confirmed (the caller
 * already knows the text is about products).
 */
export function findBrandMentions(
  text: string,
  matchers: BrandMatcher[],
  opts: { assumeContext?: boolean } = {},
): BrandMatch[] {
  const raw: Array<BrandMatch & { conditional: boolean }> = [];
  for (const m of matchers) {
    for (const a of m.aliases) {
      a.re.lastIndex = 0;
      let hit: RegExpExecArray | null;
      while ((hit = a.re.exec(text)) !== null) {
        const index = hit.index;
        const length = hit[0].length;
        let conditional = false;
        if (a.needsContext) {
          conditional = !opts.assumeContext && !hasContext(text, index, length, m.context);
        } else if (a.needsCapital && !/^[A-Z]/.test(hit[0])) {
          continue;
        }
        raw.push({ name: m.spec.name, role: m.spec.role, index, length, alias: a.alias, conditional });
      }
    }
  }

  // A conditional (ambiguous) match is also accepted when an unconditional
  // brand mention sits nearby — list context like "Baratza, Cuppa, and Steamwell".
  const unconditional = raw.filter((r) => !r.conditional);
  const accepted = raw.filter(
    (r) =>
      !r.conditional ||
      unconditional.some((u) => u.name !== r.name && Math.abs(u.index - r.index) <= BRAND_RADIUS),
  );

  // Overlapping hits at one position: keep the longest alias.
  accepted.sort((a, b) => a.index - b.index || b.length - a.length);
  const out: BrandMatch[] = [];
  let lastEnd = -1;
  for (const r of accepted) {
    if (r.index < lastEnd) continue;
    out.push({ name: r.name, role: r.role, index: r.index, length: r.length, alias: r.alias });
    lastEnd = r.index + r.length;
  }
  return out;
}

export interface BrandMentionSummary {
  mentionsOwn: boolean;
  /** Character index of the first own-brand mention, for accuracy windows. */
  ownIndex: number | null;
  competitors: string[];
  /**
   * Same-name companies the answer was really talking about. Own-brand hits in
   * those sentences are dropped from `mentionsOwn`.
   */
  confusedWith: string[];
}

/** The sentence (or line) around a position, lower-cased. */
export function sentenceAround(text: string, index: number, length: number): string {
  const before = text.slice(0, index);
  const start = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '), before.lastIndexOf('\n')) + 1;
  const after = text.slice(index + length);
  const ends = ['. ', '! ', '? ', '\n'].map((d) => after.indexOf(d)).filter((i) => i >= 0);
  const end = ends.length ? index + length + Math.min(...ends) : text.length;
  return text.slice(start, end).toLowerCase();
}

/** Which same-name company (if any) a mention at this position refers to. */
export function confusedEntityAt(
  text: string,
  index: number,
  length: number,
  entities: ConfusableEntity[] | undefined,
): string | null {
  if (!entities?.length) return null;
  const sentence = sentenceAround(text, index, length);
  for (const e of entities) {
    const signals = [...(e.terms ?? []), ...(e.domains ?? [])].map((t) => t.toLowerCase()).filter(Boolean);
    if (signals.some((t) => sentence.includes(t))) return e.name;
  }
  return null;
}

export function summarizeBrandMentions(text: string, matchers: BrandMatcher[]): BrandMentionSummary {
  const hits = findBrandMentions(text, matchers);
  const ownSpec = matchers.find((m) => m.spec.role === 'own')?.spec;
  const confusedWith = new Set<string>();
  const ownHits = hits.filter((h) => {
    if (h.role !== 'own') return false;
    const other = confusedEntityAt(text, h.index, h.length, ownSpec?.notConfusedWith);
    if (other) confusedWith.add(other);
    return !other;
  });
  const own = ownHits[0];
  const competitors = [...new Set(hits.filter((h) => h.role === 'competitor').map((h) => h.name))];
  return { mentionsOwn: !!own, ownIndex: own ? own.index : null, competitors, confusedWith: [...confusedWith] };
}

/**
 * Ontology maps are stored as `{ brands: [...] }`. Older loaders expected a
 * top-level array and silently dropped every alias when the object form was
 * used; the object form is the one on disk.
 */
type RawBrand = {
  name: string;
  role?: string;
  aliases?: string[];
  domains?: string[];
  notConfusedWith?: ConfusableEntity[];
  legacyDomains?: string[];
  ambiguousWords?: string[];
  contextWords?: string[];
};

export function parseBrandMap(raw: unknown): RawBrand[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object' && Array.isArray((raw as { brands?: unknown }).brands)) {
    return (raw as { brands: RawBrand[] }).brands;
  }
  return [];
}

/**
 * Load brand specs from the site's ontology map, then merge the knowledge-base
 * competitor list so every configured competitor has at least its own name as
 * an alias. The own brand also matches its domains and, when the knowledge base
 * sets `product.tokenSymbol`, "<SYMBOL> token(s)".
 */
export function loadBrandSpecs(
  siteId: string,
  opts: { brandName: string; ownDomains: string[]; competitors: string[]; tokenName?: string },
): BrandSpec[] {
  let fromMap: BrandSpec[] = [];
  const mapPath = resolve(getSiteDir(siteId), 'ontology', 'maps', 'brands.json');
  if (existsSync(mapPath)) {
    try {
      const raw = JSON.parse(readFileSync(mapPath, 'utf-8')) as unknown;
      fromMap = parseBrandMap(raw).map((b) => ({
        name: b.name,
        role: b.role === 'own' ? 'own' : 'competitor',
        aliases: b.aliases ?? [],
        domains: b.domains ?? [],
        ...(b.notConfusedWith?.length ? { notConfusedWith: b.notConfusedWith } : {}),
        ...(b.legacyDomains?.length ? { legacyDomains: b.legacyDomains } : {}),
        ...(b.ambiguousWords?.length ? { ambiguousWords: b.ambiguousWords } : {}),
        ...(b.contextWords?.length ? { contextWords: b.contextWords } : {}),
      }));
    } catch {
      fromMap = [];
    }
  }

  const byName = new Map(fromMap.map((b) => [b.name.toLowerCase(), b]));
  const norm = (s: string) => s.toLowerCase().replace(/\s*\(.*\)\s*$/, '').trim();

  const own: BrandSpec = byName.get(opts.brandName.toLowerCase()) ?? fromMap.find((b) => b.role === 'own') ?? {
    name: opts.brandName,
    role: 'own',
    aliases: [],
    domains: [],
  };
  own.role = 'own';
  own.aliases = [...new Set([...own.aliases, opts.brandName, ...opts.ownDomains, ...(opts.tokenName ? [`${opts.tokenName} token`, `${opts.tokenName} tokens`] : [])])];
  own.domains = [...new Set([...own.domains, ...opts.ownDomains])];

  const competitors: BrandSpec[] = [];
  for (const name of opts.competitors) {
    const key = norm(name);
    const found =
      byName.get(key) ?? fromMap.find((b) => b.role !== 'own' && b.aliases.some((a) => a.toLowerCase() === key));
    if (found) {
      if (!competitors.includes(found)) competitors.push(found);
    } else {
      // "Steamwell (Whirlco)" → aliases ["Steamwell (Whirlco)", "Steamwell"]
      const bare = name.replace(/\s*\(.*\)\s*$/, '').trim();
      competitors.push({ name, role: 'competitor', aliases: [...new Set([name, bare])], domains: [] });
    }
  }
  for (const b of fromMap) {
    if (b.role !== 'own' && !competitors.includes(b)) competitors.push(b);
  }
  return [own, ...competitors];
}
