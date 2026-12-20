import { describe, expect, it } from 'vitest';
import { parseShopping, shoppingCalls } from '../shopping.js';

describe('shopping results', () => {
  it('asks Google for each query, without the AI Overview add-on', () => {
    expect(shoppingCalls(['compact espresso machine'], 'gb')).toEqual([
      { provider: 'cloro', capability: 'search/google', options: { query: 'compact espresso machine', gl: 'GB', hl: 'en' } },
    ]);
  });
  it('reads product cards under their usual field names and finds our listing', () => {
    const data = {
      shoppingCards: [
        // The recorded shape: price as an object, the seller as `store`, no link.
        { title: 'Steamwell Mini', position: 1, price: { value: 399, currency: 'USD', raw: '$399.00' }, store: 'Steamwell', rating: 4.3, reviews: '3.7K' },
        { name: 'Grindhouse One', extractedPrice: 429, source: 'Grindhouse' },
        { title: 'Brewline Compact', price: '$449.00', seller: 'Kitchen Mart', url: 'https://shop.brewline.example/compact' },
      ],
    };
    const r = parseShopping('compact espresso machine', data, ['Brewline'], 'brewline.example');
    expect(r.listings.map((l) => [l.title, l.rank, l.seller, l.price, l.own])).toEqual([
      ['Steamwell Mini', 1, 'Steamwell', '$399.00', false],
      ['Grindhouse One', 2, 'Grindhouse', '429', false],
      ['Brewline Compact', 3, 'Kitchen Mart', '$449.00', true],
    ]);
    expect(r.ownRank).toBe(3);
    expect(parseShopping('q', { result: { shoppingCards: [{ title: 'x', seller: 'brewline' }] } }, ['Brewline'], 'brewline.example').ownRank).toBe(1);
  });
  it('records no cards as an empty result, not a failure', () => {
    expect(parseShopping('q', { organicResults: [] }, ['Brewline'], 'brewline.example')).toMatchObject({ ownRank: null, listings: [] });
  });
});
