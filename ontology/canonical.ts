/**
 * Canonical names: one ID for every thing we track over time, so a reworded prompt, a renamed
 * brand, a moved page or a re-labelled engine keeps its history.
 *
 * The registry lives with the curated maps in sites/<site>/ontology/maps/:
 *   brands.json          brands (slug, name, aliases, domains)          — existed before
 *   themes.json          topic codes and their patterns                  — existed before
 *   prompts.json         every tracked prompt: stable id, text, rewordings, source ids, intent, themes, tier
 *   intents.json         intent groups (what the asker wants): stable id, label, business value
 *   facts.json           what is true (F#) and named misconceptions (what engines get wrong)
 *   pages.json           canonical page URLs and the URLs that redirect to them
 * Engines and the action vocabulary (kinds, tactics) are fixed lists in code.
 *
 * Rule: an ID is never renumbered or reused. A new name is added on purpose (the builder or by
 * hand), never invented in a run. `validateLabels` refuses unknown labels and suggests the nearest.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadOntologyMaps, mapsDir, type BrandMapEntry } from './maps.js';

/** Answer engines, with the names each source uses for them. */
export const ENGINES = {
  chatgpt: ['chatgpt', 'openai', 'gpt'],
  gemini: ['gemini'],
  google_ai_mode: ['google_ai_mode', 'ai-mode', 'ai_mode', 'aimode', 'google-ai-mode'],
  google_ai_overview: ['google_ai_overview', 'aio', 'aioverview', 'ai_overview', 'ai-overview', 'google-ai-overview'],
  copilot: ['copilot', 'bing-ai-mode', 'bing_ai_mode', 'bing'],
  perplexity: ['perplexity', 'sonar'],
  claude: ['claude'],
} as const;
export type EngineId = keyof typeof ENGINES;

/**
 * The action vocabulary: kinds of work and the tactics within each. Tactics are the unit of
 * learning ("did a direct-answer opener work on our pages?"), so the list is closed: a new tactic
 * is added here on purpose, never invented per action.
 *
 * Each tactic belongs to exactly one kind, so the kind follows from the tactic and the same work
 * cannot be filed twice under different labels. Fixing a wrong claim about us is always accuracy,
 * on whatever page it sits.
 */
export const TACTICS = {
  outreach: ['list-row-pitch', 'review-request', 'guest-content', 'directory-listing'],
  community: ['disclosed-reply', 'creator-pitch', 'own-video'],
  page_edit: ['direct-answer-opener', 'comparison-table', 'faq-entry', 'section-expansion', 'schema-markup', 'internal-links'],
  new_page: ['alternatives-page', 'best-of-list', 'comparison-page', 'explainer', 'data-page'],
  technical: ['indexing', 'llms-txt', 'sitemap', 'crawler-access', 'redirect', 'product-feed'],
  accuracy: ['claim-fix', 'fact-box', 'correction-request', 'nap-fix'],
  meta: ['title-rewrite', 'description-rewrite', 'title-and-description'],
  content: ['refresh', 'consolidation-301', 'new-spokes'],
} as const;
export type ActionKind = keyof typeof TACTICS;
export const isKnownTactic = (kind: string, tactic: string | null | undefined): boolean =>
  !!tactic && kind in TACTICS && (TACTICS as Record<string, readonly string[]>)[kind].includes(tactic);

/** The one kind a tactic belongs to, or null for a tactic not in the vocabulary. */
export function kindOf(tactic: string | null | undefined): ActionKind | null {
  if (!tactic) return null;
  for (const [kind, list] of Object.entries(TACTICS)) if ((list as readonly string[]).includes(tactic)) return kind as ActionKind;
  return null;
}

/**
 * Tactics that were retired when every tactic got one kind, and what each old (kind, tactic) pair
 * is now. Used to migrate the ledger and to read older analysis output; never to label new work.
 */
export const RETIRED_TACTICS: Record<string, string> = {
  'outreach/correction-request': 'correction-request',
  'page_edit/claim-fix': 'claim-fix',
};
/** Tactic for an old (kind, tactic) pair: unchanged when still in the vocabulary. */
export function currentTactic(kind: string, tactic: string | null | undefined): string | null {
  if (!tactic) return null;
  return RETIRED_TACTICS[`${kind}/${tactic}`] ?? (kindOf(tactic) ? tactic : null);
}

export interface PromptEntry {
  id: string;
  text: string;
  /** Rewordings that measure the same question; matched like the text. */
  aliases: string[];
  /** Where the prompt came from, keyed by source name (e.g. a tracker export id, "panel", "curated"). */
  sources: Record<string, string | undefined>;
  intent: string | null;
  themes: string[];
  /** core = run often; full = run every two weeks; archived = kept only so old records resolve. */
  tier: 'core' | 'full' | 'archived';
  /** Wording presupposes something we cannot honestly claim ("no fees"): never in the core. */
  premiseConflict: boolean;
  addedAt: string;
}
export interface IntentEntry {
  id: string;
  label: string;
  value: 'high' | 'medium' | 'low';
  /** What belongs in the group, when the label alone is not enough (classifiers read it). */
  description?: string;
}
export interface FactEntry {
  id: string;
  text: string;
  section: string;
  source: string;
}
export interface MisconceptionEntry {
  id: string;
  label: string;
  /** Fact ids it contradicts. */
  contradicts: string[];
  /** Lowercase phrases that identify it in an answer or a claim. */
  phrases: string[];
  severity: 'high' | 'medium' | 'low';
  /** true = not false, just not something we say publicly. */
  offMessage?: boolean;
}
export interface PageEntry {
  canonical: string;
  aliases: string[];
  why?: string;
}
/** A search keyword placed in an intent group (maps/keywords.json, written by decisions/ledger/keywords.mjs). */
export interface KeywordEntry {
  /** keywordDedupeKey of the keyword: inflections of one search share it. */
  key: string;
  keyword: string;
  /** The intent group a searcher of it belongs to; null when fit is not "group". */
  intent: string | null;
  /** group = in an intent group; ours-no-group = about us but no group covers it yet; off-topic. (Older entries: intent null = off-topic.) */
  fit?: 'group' | 'ours-no-group' | 'off-topic';
  /** The classifier's probability for its answer, and whether a person should look at it. */
  p?: number;
  needsReview?: boolean;
  /** Set when a person (or a recorded review) checked the entry; reruns never change it. */
  checkedBy?: string;
  searchVolume?: number;
  reason: string;
  at: string;
}

export interface Canonical {
  siteId: string;
  prompts: PromptEntry[];
  intents: IntentEntry[];
  facts: FactEntry[];
  misconceptions: MisconceptionEntry[];
  pages: PageEntry[];
  brands: BrandMapEntry[];
  promptById: Map<string, PromptEntry>;
  promptByText: Map<string, PromptEntry>;
  promptBySource: Map<string, PromptEntry>;
  pageByUrl: Map<string, string>;
  brandByName: Map<string, BrandMapEntry>;
  /** Keyword fit, by keywordDedupeKey. Missing = not classified yet. */
  keywords: Map<string, KeywordEntry>;
}

/** Collapse inflections so "espresso machine" / "espresso machines" / "machines espresso" are one keyword. */
export function keywordDedupeKey(keyword: string): string {
  return keyword
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 ? w.replace(/(ies|es|s)$/, (m) => (m === 'ies' ? 'y' : '')) : w))
    .sort()
    .join(' ');
}

export const normText = (s: string): string =>
  s.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9$%' ]+/g, ' ').replace(/\s+/g, ' ').trim();

export function normUrl(u: string): string {
  try {
    const x = new URL(u.trim());
    x.hash = '';
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|ref$|via$|srsltid|gclid|fbclid|ct$|pt$)/i.test(k)) x.searchParams.delete(k);
    const q = x.searchParams.toString();
    return `https://${x.hostname.replace(/^www\./, '').toLowerCase()}${x.pathname.replace(/\/+$/, '')}${q ? `?${q}` : ''}`;
  } catch {
    return u;
  }
}

/**
 * Id prefix for a site's prompts: the one its existing prompt ids already use ("bl" for "bl-p-ab12cd3"),
 * else the first two letters of the site id. Fixed once a site has prompts, so ids never mix prefixes.
 */
function sitePrefix(siteId: string): string {
  const file = resolve(mapsDir(siteId), 'prompts.json');
  if (existsSync(file)) {
    const prompts = (JSON.parse(readFileSync(file, 'utf8')) as { prompts?: Array<{ id?: string }> }).prompts ?? [];
    for (const p of prompts) {
      const m = /^([a-z0-9]+)-p-/.exec(p.id ?? '');
      if (m) return m[1];
    }
  }
  return siteId.replace(/[^a-z0-9]/gi, '').slice(0, 2).toLowerCase();
}
/** A new prompt's id: from its first wording, so it never changes when the prompt is reworded later. */
export const newPromptId = (siteId: string, text: string): string =>
  `${sitePrefix(siteId)}-p-${createHash('sha1').update(normText(text)).digest('hex').slice(0, 7)}`;

const readJson = <T>(path: string, fallback: T): T => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : fallback);

export function loadCanonical(siteId: string): Canonical {
  const dir = mapsDir(siteId);
  const maps = loadOntologyMaps(siteId);
  const prompts = readJson<{ prompts: PromptEntry[] }>(resolve(dir, 'prompts.json'), { prompts: [] }).prompts;
  const intents = readJson<{ intents: IntentEntry[] }>(resolve(dir, 'intents.json'), { intents: [] }).intents;
  const factsFile = readJson<{ facts: FactEntry[]; misconceptions: MisconceptionEntry[] }>(resolve(dir, 'facts.json'), { facts: [], misconceptions: [] });
  const pages = readJson<{ pages: PageEntry[] }>(resolve(dir, 'pages.json'), { pages: [] }).pages;
  const keywords = readJson<{ keywords: KeywordEntry[] }>(resolve(dir, 'keywords.json'), { keywords: [] }).keywords;
  const promptByText = new Map<string, PromptEntry>();
  const promptBySource = new Map<string, PromptEntry>();
  for (const p of prompts) {
    for (const t of [p.text, ...p.aliases]) promptByText.set(normText(t), p);
    for (const [k, v] of Object.entries(p.sources)) if (v) promptBySource.set(`${k}:${v}`, p);
  }
  const pageByUrl = new Map<string, string>();
  for (const p of pages) {
    pageByUrl.set(normUrl(p.canonical), normUrl(p.canonical));
    for (const a of p.aliases) pageByUrl.set(normUrl(a), normUrl(p.canonical));
  }
  const brandByName = new Map<string, BrandMapEntry>();
  for (const b of maps.brands) for (const n of [b.slug, b.name, ...b.aliases]) brandByName.set(normText(n), b);
  return {
    siteId,
    prompts,
    intents,
    facts: factsFile.facts,
    misconceptions: factsFile.misconceptions,
    pages,
    brands: maps.brands,
    promptById: new Map(prompts.map((p) => [p.id, p])),
    promptByText,
    promptBySource,
    pageByUrl,
    brandByName,
    keywords: new Map(keywords.map((k) => [k.key, k])),
  };
}

export class UnknownLabelError extends Error {
  constructor(
    public kind: string,
    public label: string,
    public suggestion: string | null,
  ) {
    super(`Unknown ${kind} "${label}"${suggestion ? ` — did you mean "${suggestion}"?` : ''}. Add it to the registry on purpose rather than inventing a new label.`);
  }
}

function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
export function closest(options: string[], label: string): string | null {
  let best: string | null = null;
  let bestD = Infinity;
  for (const o of options) {
    const dd = distance(normText(o), normText(label));
    if (dd < bestD) (bestD = dd), (best = o);
  }
  return best && bestD <= Math.max(3, Math.floor(normText(label).length / 3)) ? best : null;
}

/** Engine id from any source's name for it. Throws on an unknown engine. */
export function canonEngine(name: string): EngineId {
  const n = name.toLowerCase().trim();
  for (const [id, names] of Object.entries(ENGINES)) if ((names as readonly string[]).includes(n)) return id as EngineId;
  throw new UnknownLabelError('engine', name, closest(Object.values(ENGINES).flat(), name));
}

/** Brand slug from a name, alias or domain; null when the brand is not in brands.json. */
export function canonBrand(c: Canonical, name: string): string | null {
  return c.brandByName.get(normText(name))?.slug ?? null;
}

/** Canonical URL: normalised, and followed through any redirect alias. */
export function canonPage(c: Canonical, url: string): string {
  const n = normUrl(url);
  return c.pageByUrl.get(n) ?? n;
}

/** Prompt id from an id, a source id ("<source>:<id>", e.g. "tracker:<uuid>") or the text (or a known rewording). */
export function canonPrompt(c: Canonical, ref: { id?: string; source?: string; text?: string }): string | null {
  if (ref.id && c.promptById.has(ref.id)) return ref.id;
  if (ref.source && c.promptBySource.has(ref.source)) return c.promptBySource.get(ref.source)!.id;
  if (ref.text) return c.promptByText.get(normText(ref.text))?.id ?? null;
  return null;
}

/** Misconception ids a claim (or answer sentence) matches. */
export function matchMisconceptions(c: Canonical, text: string): string[] {
  const t = text.toLowerCase();
  return c.misconceptions.filter((m) => m.phrases.some((p) => t.includes(p))).map((m) => m.id);
}

/** Labels that must come from the registry; returns problems instead of throwing. */
export function validateLabels(
  c: Canonical,
  rec: { engine?: string; brands?: string[]; promptIds?: string[]; intents?: string[]; misconceptions?: string[] },
): string[] {
  const problems: string[] = [];
  if (rec.engine) {
    try {
      canonEngine(rec.engine);
    } catch (e) {
      problems.push((e as Error).message);
    }
  }
  for (const b of rec.brands ?? []) if (!canonBrand(c, b)) problems.push(new UnknownLabelError('brand', b, closest(c.brands.map((x) => x.name), b)).message);
  for (const p of rec.promptIds ?? []) if (!c.promptById.has(p)) problems.push(new UnknownLabelError('prompt id', p, null).message);
  for (const i of rec.intents ?? []) if (!c.intents.some((x) => x.id === i)) problems.push(new UnknownLabelError('intent', i, closest(c.intents.map((x) => x.id), i)).message);
  for (const m of rec.misconceptions ?? []) if (!c.misconceptions.some((x) => x.id === m)) problems.push(new UnknownLabelError('misconception', m, closest(c.misconceptions.map((x) => x.id), m)).message);
  return problems;
}

/**
 * What a piece of work is about, as a stable id, so the same work is recognised however it is
 * worded and whether or not its page exists yet. A title never decides it when anything better is
 * known (titles carry counts that change every run).
 *
 *   page:<canonical url>   work on one page (edits, pitches, replies, claim fixes)
 *   rival:<brand slug>     an alternatives or comparison page about one rival
 *   intent:<intent id>     a new page for an intent group (best-of, explainer)
 *   mis:<misconception>    stating a fact where engines look, against one misconception
 *   keyword:<dedupe key>   a keyword not (yet) placed in an intent group
 *   engine:<id>, robots, sitemap   site-wide technical work
 *   title:<words>          last resort: the title without numbers or quotes
 */
export interface SubjectInput {
  kind?: string | null;
  tactic?: string | null;
  target?: string | null;
  title?: string | null;
  promptIds?: string[];
  /** The rule's own subject (brand:x, intent:x, misconception:x, engine:x, robots, sitemap). */
  subjectId?: string | null;
  intent?: string | null;
  misconceptions?: string[] | null;
}

/** The rival a text is about: the competitor named earliest in it (titles, URLs, slugs). */
export function rivalIn(c: Canonical, text: string): string | null {
  const t = ` ${normText(text)} `;
  let best: { slug: string; at: number } | null = null;
  for (const b of c.brands.filter((x) => x.role === 'competitor')) {
    const names = [b.slug.replace(/-/g, ' '), b.slug.replace(/-/g, ''), b.name, ...b.aliases].map(normText).filter((n) => n.length >= 3);
    for (const n of new Set(names.flatMap((x) => [x, x.replace(/ /g, '')]))) {
      const at = t.indexOf(` ${n} `);
      if (at > -1 && (!best || at < best.at)) best = { slug: b.slug, at };
    }
  }
  return best?.slug ?? null;
}

/** The intent group most of these prompts belong to. */
export function majorityIntent(c: Canonical, promptIds: string[]): string | null {
  const n = new Map<string, number>();
  for (const id of promptIds) {
    const i = c.promptById.get(id)?.intent;
    if (i) n.set(i, (n.get(i) ?? 0) + 1);
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}

const titleSubject = (title: string | null | undefined) =>
  `title:${normText(String(title ?? '').replace(/\d[\d,.%$]*/g, ' ').replace(/[“”"‘’]/g, ' ')).replace(/ /g, '-').slice(0, 80)}`;
/** The keyword a keyword-gap title quotes ("Keyword gap: “how to earn cash fast” (…)"). */
const quotedKeyword = (title: string | null | undefined) => String(title ?? '').match(/[“"]([^”"]+)[”"]/)?.[1] ?? null;

export function subjectOf(c: Canonical, a: SubjectInput): string {
  const kind = kindOf(a.tactic) ?? a.kind ?? '';
  const sid = a.subjectId ?? '';
  const page = a.target ? `page:${canonPage(c, a.target)}` : null;
  const typed = /^(engine:|robots$|sitemap$)/.test(sid) ? sid : null;
  const intent = a.intent ?? (sid.startsWith('intent:') ? sid.slice(7) : null) ?? majorityIntent(c, a.promptIds ?? []);
  const kw = quotedKeyword(a.title);
  const kwEntry = kw ? c.keywords.get(keywordDedupeKey(kw)) : undefined;
  const mis = a.misconceptions?.[0] ?? (sid.startsWith('misconception:') ? sid.slice(14) : null);
  const rival = sid.startsWith('brand:') ? sid.slice(6) : null;

  if (kind === 'new_page') {
    if (a.tactic === 'alternatives-page' || a.tactic === 'comparison-page') {
      const r = rival ?? rivalIn(c, `${a.title ?? ''} ${a.target ?? ''}`);
      if (r) return `rival:${r}`;
    }
    // A keyword gap is about its keyword's intent group; a page that does not exist yet is
    // identified by what it is for, not by the URL someone proposed for it.
    if (kwEntry?.intent) return `intent:${kwEntry.intent}`;
    if (intent) return `intent:${intent}`;
    if (kw) return `keyword:${keywordDedupeKey(kw)}`;
    return page ?? titleSubject(a.title);
  }
  if (kind === 'accuracy' && a.tactic === 'fact-box') return mis ? `mis:${mis}` : page ?? titleSubject(a.title);
  if (kind === 'accuracy') return page ?? (mis ? `mis:${mis}` : titleSubject(a.title));
  if (kind === 'technical') return page ?? typed ?? titleSubject(a.title);
  return page ?? typed ?? (intent ? `intent:${intent}` : titleSubject(a.title));
}
export const isPageSubject = (s: string | null | undefined): boolean => !!s && s.startsWith('page:');
