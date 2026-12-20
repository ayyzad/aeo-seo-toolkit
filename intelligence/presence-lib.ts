/**
 * Shared by `npm run local-presence` and `npm run store-presence`: fetch a site's own pages, run the pure checks
 * (shared/local/nap.ts, shared/store/product.ts) and write a dated snapshot plus latest.json, the ontology seed.
 * The fetcher is injected so tests pass HTML.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mapLimit } from '../shared/lib/concurrency.js';
import { checkNapPage, expectedFrom, napPageUrls } from '../shared/local/nap.js';
import type { LocalSnapshot, MapPackResult } from '../shared/local/types.js';
import type { SiteConfig } from '../shared/sites/types.js';
import { checkProductPage, productPageUrls } from '../shared/store/product.js';
import type { ShoppingResult, StoreSnapshot } from '../shared/store/types.js';
import { alexandria, estimateCredits, isFirecrawlConfigured, type AlexandriaCall } from '../shared/lib/alexandria.js';
import { mapPackCalls, parseMapPack } from '../shared/local/maps.js';
import { parseShopping, shoppingCalls } from '../shared/store/shopping.js';

export interface FetchedPage {
  status: number;
  html: string;
}
export type PageFetcher = (url: string) => Promise<FetchedPage>;

/** A plain GET with a browser-like Accept header. Status 0 when the request fails. */
export const plainFetch: PageFetcher = async (url) => {
  try {
    const res = await fetch(url, { headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': 'aeo-seo-toolkit (site check)' }, redirect: 'follow' });
    return { status: res.status, html: res.ok ? await res.text() : '' };
  } catch {
    return { status: 0, html: '' };
  }
};

/** Canonical URLs from sites/<id>/ontology/maps/pages.json (empty when there is none). */
export function mapPageUrls(siteDir: string): string[] {
  const p = resolve(siteDir, 'ontology', 'maps', 'pages.json');
  if (!existsSync(p)) return [];
  const pages = (JSON.parse(readFileSync(p, 'utf-8')).pages ?? []) as Array<{ canonical?: string }>;
  return pages.map((x) => x.canonical).filter((u): u is string => Boolean(u));
}

const meta = (siteId: string, now: Date) => {
  const date = now.toISOString().slice(0, 10);
  return { siteId, generatedAt: now.toISOString(), window: { id: date } };
};

export async function buildLocalSnapshot(opts: {
  site: SiteConfig;
  mapPages: string[];
  fetcher?: PageFetcher;
  mapPack?: MapPackResult[] | null;
  now?: Date;
}): Promise<LocalSnapshot> {
  const { site } = opts;
  if (!site.local) throw new Error(`${site.id}: site.config.ts has no \`local\` block (address, city, phone). See docs/business-types.md.`);
  const expected = expectedFrom(site.displayName, site.local);
  const urls = napPageUrls(site.domain, site.local, opts.mapPages);
  const fetcher = opts.fetcher ?? plainFetch;
  const pages = await mapLimit(urls, 4, async (url) => {
    const { status, html } = await fetcher(url);
    return checkNapPage(url, status, html, expected);
  });
  return { meta: meta(site.id, opts.now ?? new Date()), expected, pages, mapPack: opts.mapPack ?? null };
}

export async function buildStoreSnapshot(opts: {
  site: SiteConfig;
  mapPages: string[];
  fetcher?: PageFetcher;
  shopping?: ShoppingResult[] | null;
  now?: Date;
}): Promise<StoreSnapshot> {
  const { site } = opts;
  const urls = productPageUrls(site.domain, site.store?.productPages, opts.mapPages);
  if (!urls.length) throw new Error(`${site.id}: no product pages to check. List them in site.config.ts under store.productPages, or add them to ontology/maps/pages.json.`);
  const fetcher = opts.fetcher ?? plainFetch;
  const pages = await mapLimit(urls, 4, async (url) => {
    const { status, html } = await fetcher(url);
    return checkProductPage(url, status, html);
  });
  return { meta: meta(site.id, opts.now ?? new Date()), pages, shopping: opts.shopping ?? null };
}

/**
 * Writes <dir>/<date>.json, and latest.json unless every page failed to load (a network outage must not
 * replace the last good seed with a snapshot that says every page lost its address).
 */
export function writeSnapshot(dir: string, snap: { meta: { window: { id: string } }; pages: Array<{ status: number }> }): { dated: string; promoted: boolean } {
  mkdirSync(dir, { recursive: true });
  const json = JSON.stringify(snap, null, 2) + '\n';
  const dated = join(dir, `${snap.meta.window.id}.json`);
  writeFileSync(dated, json);
  const promoted = snap.pages.some((p) => p.status > 0 && p.status < 400);
  if (promoted) writeFileSync(join(dir, 'latest.json'), json);
  return { dated, promoted };
}

/** The paid half of a presence run: which calls it would make and what they cost. */
export interface PaidPlan {
  calls: AlexandriaCall[];
  credits: number;
  /** Why nothing is collected (no queries, --free, no key); null when the calls will run. */
  skip: string | null;
}

export function planPaid(calls: AlexandriaCall[], opts: { free?: boolean; what: string; configKey: string }): PaidPlan {
  const credits = estimateCredits(calls);
  if (!calls.length) return { calls, credits, skip: `no ${opts.configKey} in site.config.ts` };
  if (opts.free) return { calls, credits, skip: '--free' };
  if (!isFirecrawlConfigured()) return { calls, credits, skip: 'FIRECRAWL_API_KEY not set' };
  return { calls, credits, skip: null };
}

export const mapPackPlan = (site: SiteConfig, free?: boolean) =>
  planPaid(site.local ? mapPackCalls(site.local) : [], { free, what: 'map results', configKey: 'local.mapsQueries' });

export const shoppingPlan = (site: SiteConfig, free?: boolean) =>
  planPaid(shoppingCalls(site.store?.shoppingQueries ?? [], site.store?.country), { free, what: 'shopping results', configKey: 'store.shoppingQueries' });

/** Runs the map calls. A query whose call failed is left out (and reported), not recorded as "absent". */
export async function collectMapPack(site: SiteConfig, plan: PaidPlan, warn: (m: string) => void = console.warn): Promise<MapPackResult[]> {
  const want = expectedFrom(site.displayName, site.local!);
  const results = await alexandria(plan.calls);
  const out: MapPackResult[] = [];
  results.forEach((r, i) => {
    const query = String(plan.calls[i]!.options?.query ?? '');
    if (r.error) warn(`Map results for "${query}" failed: ${r.error.message}`);
    else out.push(parseMapPack(query, r.data ?? r.records, want, site.domain));
  });
  return out;
}

export async function collectShopping(site: SiteConfig, plan: PaidPlan, ownNames: string[], warn: (m: string) => void = console.warn): Promise<ShoppingResult[]> {
  const results = await alexandria(plan.calls);
  const out: ShoppingResult[] = [];
  results.forEach((r, i) => {
    const query = String(plan.calls[i]!.options?.query ?? '');
    if (r.error) warn(`Shopping results for "${query}" failed: ${r.error.message}`);
    else out.push(parseShopping(query, r.data, ownNames, site.domain));
  });
  return out;
}
