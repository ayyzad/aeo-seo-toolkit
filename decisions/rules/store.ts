/**
 * Online store rules (siteType "store"), from ontology/ingest/store.ts:
 * - a product page without complete schema.org Product data (an Offer with price, currency and availability,
 *   plus image, brand and an identifier): one `schema-markup` per page, scored by what is missing;
 * - the store is missing from shopping results where rival sellers show: one `product-feed` (submit or fix the
 *   Merchant Center feed), carrying every query it would move.
 */
import { opportunityOntId } from '../../ontology/ids.js';
import type { GraphBuilder } from '../../ontology/graph.js';
import type { Decision } from '../../ontology/types.js';
import type { OntId } from '../../ontology/ids.js';
import { ISSUE_TEXT, ISSUE_WEIGHT, type ProductPageFinding } from '../../shared/store/product.js';
import type { ShoppingResult } from '../../shared/store/types.js';

/** Where a product feed is managed: the target the feed action keeps across runs. */
export const MERCHANT_CENTER_URL = 'https://merchants.google.com/';

const pathOf = (url: string) => {
  try {
    return new URL(url).pathname || '/';
  } catch {
    return url;
  }
};
const round = (x: number) => Math.round(Math.min(1, x) * 1000) / 1000;

export function synthesizeStoreDecisions(g: GraphBuilder, windowId: string | null): Decision[] {
  const win = windowId || 'unknown';
  const out: Decision[] = [];
  const obs = g.objectsOfType('Observation').filter((o) => o.props.source === 'store');
  const aboutOf = (id: OntId) => g.linksOfType('about').filter((l) => l.from === id).map((l) => l.to);
  const opportunity = (subjectId: OntId, tactic: string, title: string, score: number, action: string, supports: OntId[], targets: OntId[]) => {
    const id = opportunityOntId('product-gap', `${subjectId}:${tactic}`, win);
    g.ensure(id, 'Opportunity', title, { type: 'product-gap', score, action, tactic });
    for (const t of targets) if (g.has(t)) g.link('targets', id, t);
    for (const s of supports) g.link('supports', s, id);
    return id;
  };

  for (const o of obs.filter((x) => x.props.check === 'product-markup')) {
    const p = o.props as unknown as ProductPageFinding;
    if (!p.status || p.status >= 400 || !p.issues.length) continue;
    const [pageId] = aboutOf(o.id);
    if (!pageId) continue;
    const weights = p.issues.map((i) => ISSUE_WEIGHT[i]);
    const score = round(Math.max(...weights) + 0.05 * (weights.length - 1));
    const missing = p.issues.map((i) => ISSUE_TEXT[i]);
    const title = `Complete the product data on ${p.name ?? pathOf(p.url)}: ${missing.join(', ')}`;
    const action =
      p.issues[0] === 'no-product-markup'
        ? `Add schema.org Product JSON-LD to ${pathOf(p.url)}: name, image, brand, sku or gtin, and an Offer with price, priceCurrency and availability that match the page.`
        : `Fill in the missing fields in the Product JSON-LD on ${pathOf(p.url)} (${missing.join('; ')}), with values that match what the page shows.`;
    const id = opportunity(pageId, 'schema-markup', title, score, action, [o.id], [pageId]);
    out.push({
      id,
      type: 'product-gap',
      subjectId: pageId,
      title,
      score,
      action,
      reasons: [`${pathOf(p.url)}: ${missing.join('; ')}. Shopping results and AI shopping answers read this markup.`],
      evidence: [{ source: 'site', objectId: o.id, summary: missing.join('; ') }],
      themes: [],
      sources: ['site'],
      kind: 'page_edit',
      tactic: 'schema-markup',
      target: p.url,
    });
  }

  const shopping = obs.filter((x) => x.props.check === 'shopping').map((o) => ({ o, r: o.props as unknown as ShoppingResult }));
  const absent = shopping.filter(({ r }) => r.ownRank === null && r.listings.filter((l) => !l.own).length >= 2);
  if (absent.length) {
    const site = aboutOf(absent[0]!.o.id)[0];
    const subjectId = site ?? 'store:feed';
    const title = 'Submit a complete product feed so the store shows in shopping results';
    const score = round(0.5 + 0.08 * absent.length);
    const action = 'Set up or fix the Merchant Center product feed (free listings): every product with its title, price, availability, image, brand and GTIN, matching the product pages. Then check the feed\'s diagnostics for disapprovals.';
    const id = opportunity(subjectId, 'product-feed', title, score, action, absent.map(({ o }) => o.id), site ? [site] : []);
    out.push({
      id,
      type: 'product-gap',
      subjectId,
      title,
      score,
      action,
      reasons: absent.map(({ r }) => `Not in ${r.surface} results for "${r.query}" (${r.listings.filter((l) => !l.own).slice(0, 3).map((l) => l.seller ?? l.title).join(', ')} are)`),
      evidence: absent.map(({ o, r }) => ({ source: 'serp' as const, objectId: o.id, summary: `${r.surface} "${r.query}": absent, ${r.listings.length} listings` })),
      themes: [],
      sources: ['serp'],
      kind: 'technical',
      tactic: 'product-feed',
      target: MERCHANT_CENTER_URL,
    });
  }
  return out;
}
