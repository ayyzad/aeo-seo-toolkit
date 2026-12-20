import { describe, expect, it } from 'vitest';
import { isOwnPlace, mapPackCalls, parseMapPack } from '../maps.js';

const want = { name: 'Brewline', address: '12 Harbour St', city: 'Leith', phone: '+44 131 555 0100' };
const local = { address: '12 Harbour St', city: 'Leith', phone: '0131 555 0100', mapsQueries: ['espresso repair leith', 'coffee shop leith'] };

describe('map results', () => {
  it('makes one call per maps query, ranked for the country when one is set', () => {
    const calls = mapPackCalls({ ...local, country: 'GB' });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ provider: 'firecrawl-maps', capability: 'businesses/search', options: { query: 'espresso repair leith', country: 'gb', limit: 10 } });
    expect(mapPackCalls({ ...local, mapsQueries: undefined })).toEqual([]);
  });
  it('recognises the business by phone, website or exact name', () => {
    expect(isOwnPlace({ name: 'Brewline Leith', phone_e164: '+441315550100' }, want, 'brewline.example')).toBe(true);
    expect(isOwnPlace({ name: 'Brew Line', website: 'https://www.brewline.example/visit' }, want, 'brewline.example')).toBe(true);
    expect(isOwnPlace({ name: 'Brewline' }, want, 'brewline.example')).toBe(true);
    expect(isOwnPlace({ name: 'Steamwell', phone: '0131 555 0199', website: 'https://steamwell.example' }, want, 'brewline.example')).toBe(false);
  });
  it('ranks places in order, drops closed ones and finds our position', () => {
    const data = {
      results: [
        { name: 'Steamwell', rating: 4.6, review_count: 210, website: 'https://steamwell.example' },
        { name: 'Old Roastery', business_status: 'permanently_closed', review_count: 40 },
        { name: 'Grindhouse', rating: 4.2, review_count: 95 },
        { name: 'Brewline', rating: 4.8, review_count: 12, phone: '0131 555 0100' },
      ],
    };
    const r = parseMapPack('coffee shop leith', data, want, 'brewline.example');
    expect(r.listings.map((l) => [l.name, l.rank, l.reviews, l.own])).toEqual([
      ['Steamwell', 1, 210, false],
      ['Grindhouse', 2, 95, false],
      ['Brewline', 3, 12, true],
    ]);
    expect(r.ownRank).toBe(3);
    expect(parseMapPack('q', { results: [] }, want, 'brewline.example')).toEqual({ query: 'q', ownRank: null, listings: [] });
  });
});
