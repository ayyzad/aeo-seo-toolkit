import { describe, expect, it } from 'vitest';
import { checkProductPage, productPageUrls } from '../product.js';

const ld = (o: object) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;
const complete = {
  '@type': 'Product',
  name: 'Brewline Compact',
  image: 'https://brewline.example/compact.jpg',
  brand: { '@type': 'Brand', name: 'Brewline' },
  sku: 'BL-C1',
  offers: { '@type': 'Offer', price: '449.00', priceCurrency: 'GBP', availability: 'https://schema.org/InStock' },
};

describe('checkProductPage', () => {
  it('finds nothing wrong with complete markup', () => {
    const f = checkProductPage('https://brewline.example/products/compact', 200, ld(complete));
    expect(f).toMatchObject({ name: 'Brewline Compact', price: '449.00', currency: 'GBP', availability: 'InStock', issues: [] });
  });
  it('lists each missing field', () => {
    const { image: _i, sku: _s, ...rest } = complete;
    const f = checkProductPage('u', 200, ld({ ...rest, offers: { '@type': 'Offer', price: '449.00' } }));
    expect(f.issues).toEqual(['no-currency', 'no-availability', 'no-image', 'no-identifier']);
  });
  it('reads an AggregateOffer and a @graph', () => {
    const html = ld({ '@context': 'https://schema.org', '@graph': [{ ...complete, offers: { '@type': 'AggregateOffer', lowPrice: 399, priceCurrency: 'GBP', availability: 'InStock' } }] });
    expect(checkProductPage('u', 200, html)).toMatchObject({ price: '399', issues: [] });
  });
  it('reads identifiers and offers on a ProductGroup\'s variants', () => {
    const { sku: _s, offers, ...group } = complete;
    const variant = (sku?: string) => ({ '@type': 'Product', name: 'Brewline Compact 1L', ...(sku ? { sku } : {}), offers });
    const withIds = ld({ ...group, '@type': 'ProductGroup', productGroupID: 'BL-C', hasVariant: [variant('BL-C1'), variant()] });
    expect(checkProductPage('u', 200, withIds)).toMatchObject({ price: '449.00', issues: [] });
    const without = ld({ ...group, '@type': 'ProductGroup', productGroupID: 'BL-C', hasVariant: [variant(), variant()] });
    expect(checkProductPage('u', 200, without).issues).toEqual(['no-identifier']);
  });
  it('reports a page with no Product markup', () => {
    expect(checkProductPage('u', 200, '<html></html>').issues).toEqual(['no-product-markup']);
  });
});

describe('productPageUrls', () => {
  it('falls back to product-looking pages from pages.json', () => {
    expect(productPageUrls('brewline.example', undefined, ['https://brewline.example/products/compact', 'https://brewline.example/beans'])).toEqual([
      'https://brewline.example/products/compact',
    ]);
  });
});
