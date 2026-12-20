/**
 * schema.org Product data on an online store's product pages: what Google's shopping results, merchant
 * listings and AI shopping answers read (name, image, brand, an identifier, and an Offer with price,
 * currency and availability). Pure: the command fetches the pages; tests pass HTML.
 */
import { first, jsonLdNodes, text, typesOf, type JsonLdNode } from '../lib/jsonld.js';

export type ProductIssue =
  | 'no-product-markup'
  | 'no-offer'
  | 'no-price'
  | 'no-currency'
  | 'no-availability'
  | 'no-image'
  | 'no-brand'
  | 'no-identifier';

/** How much each gap costs: without an offer there is nothing to list; an identifier or brand mostly helps matching. */
export const ISSUE_WEIGHT: Record<ProductIssue, number> = {
  'no-product-markup': 0.7,
  'no-offer': 0.6,
  'no-price': 0.6,
  'no-currency': 0.5,
  'no-availability': 0.5,
  'no-image': 0.45,
  'no-brand': 0.35,
  'no-identifier': 0.35,
};

export const ISSUE_TEXT: Record<ProductIssue, string> = {
  'no-product-markup': 'no schema.org Product markup',
  'no-offer': 'Product markup with no Offer',
  'no-price': 'Offer with no price',
  'no-currency': 'Offer with no priceCurrency',
  'no-availability': 'Offer with no availability',
  'no-image': 'Product with no image',
  'no-brand': 'Product with no brand',
  'no-identifier': 'Product with no sku, gtin or mpn',
};

export interface ProductPageFinding {
  url: string;
  status: number;
  /** Product name from the markup, when there is one. */
  name: string | null;
  price: string | null;
  currency: string | null;
  availability: string | null;
  issues: ProductIssue[];
}

const isProduct = (n: JsonLdNode) => typesOf(n).some((t) => /^(Product|ProductGroup|IndividualProduct|ProductModel)$/.test(t));

/** Offers can be one Offer, a list, or an AggregateOffer (lowPrice instead of price). */
function offerOf(p: JsonLdNode): Record<string, unknown> | null {
  const o = first(p.offers);
  if (o && typeof o === 'object') return o as Record<string, unknown>;
  // A ProductGroup carries its offers on the variants.
  const variant = first(p.hasVariant);
  if (variant && typeof variant === 'object') return offerOf(variant as JsonLdNode);
  return null;
}

export function checkProductPage(url: string, status: number, html: string): ProductPageFinding {
  const products = html ? jsonLdNodes(html).filter(isProduct) : [];
  if (!products.length) return { url, status, name: null, price: null, currency: null, availability: null, issues: ['no-product-markup'] };
  // The page's main product: the first with an offer, else the first.
  const p = products.find((x) => offerOf(x)) ?? products[0]!;
  const issues: ProductIssue[] = [];
  const offer = offerOf(p);
  const price = offer ? text(offer.price ?? offer.lowPrice ?? (first(offer.priceSpecification) as any)?.price) : '';
  const currency = offer ? text(offer.priceCurrency ?? (first(offer.priceSpecification) as any)?.priceCurrency) : '';
  const availability = offer ? text(offer.availability) : '';
  if (!offer) issues.push('no-offer');
  else {
    if (!price) issues.push('no-price');
    if (!currency) issues.push('no-currency');
    if (!availability) issues.push('no-availability');
  }
  if (!text(p.image)) issues.push('no-image');
  if (!text(p.brand)) issues.push('no-brand');
  // A ProductGroup carries its identifiers on the variants (one per size or colour), like its offers.
  const hasId = (n: JsonLdNode) => ['sku', 'gtin', 'gtin8', 'gtin12', 'gtin13', 'gtin14', 'mpn'].some((k) => text(n[k]));
  const variants = ([] as unknown[]).concat(p.hasVariant ?? []).filter((v): v is JsonLdNode => Boolean(v) && typeof v === 'object');
  if (!hasId(p) && !variants.some(hasId)) issues.push('no-identifier');
  return {
    url,
    status,
    name: text(p.name) || null,
    price: price || null,
    currency: currency || null,
    availability: availability ? availability.replace(/^https?:\/\/schema\.org\//, '') : null,
    issues,
  };
}

/** Which pages to check: the config's list, else pages.json entries that look like product pages. */
export function productPageUrls(domain: string, productPages: string[] | undefined, mapPages: string[]): string[] {
  const abs = (p: string) => (/^https?:\/\//.test(p) ? p : `https://${domain}${p.startsWith('/') ? '' : '/'}${p}`);
  if (productPages?.length) return [...new Set(productPages.map(abs))];
  return [...new Set(mapPages.filter((u) => /\/products?\/[^/]+/i.test(u)).map(abs))].slice(0, 40);
}
