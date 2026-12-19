/**
 * Local business and online store rules, fed through the ingests exactly as `npm run intelligence` does.
 * Fixtures are the fictional Brewline (sites/example-site).
 */
import { describe, expect, it } from 'vitest';
import { GraphBuilder } from '../../ontology/graph.js';
import { brandOntId } from '../../ontology/ids.js';
import { loadOntologyMaps } from '../../ontology/maps.js';
import { ingestLocalSnapshot } from '../../ontology/ingest/local.js';
import { ingestStoreSnapshot } from '../../ontology/ingest/store.js';
import { kindOf } from '../../ontology/canonical.js';
import { BUSINESS_PROFILE_URL, synthesizeLocalDecisions } from '../rules/local.js';
import { MERCHANT_CENTER_URL, synthesizeStoreDecisions } from '../rules/store.js';
import type { LocalSnapshot } from '../../shared/local/types.js';
import type { StoreSnapshot } from '../../shared/store/types.js';

const maps = loadOntologyMaps('example-site');
const meta = { siteId: 'example-site', generatedAt: '2026-12-19T00:00:00Z', window: { id: '2026-12-19' } };
const graph = () => {
  const g = new GraphBuilder('example-site');
  for (const b of maps.brands) g.ensure(brandOntId(b.slug), 'Brand', b.name, { role: b.role });
  return g;
};
const okPage = { status: 200, showsName: true, showsAddress: true, showsPhone: true, otherPhones: [], schema: 'matches' as const, schemaDiffers: [] };
const expected = { name: 'Brewline', address: '12 Harbour St', city: 'Leith', phone: '0131 555 0100' };

describe('local rules', () => {
  const snap: LocalSnapshot = {
    meta,
    expected,
    pages: [
      { url: 'https://brewline.example/', ...okPage, schema: 'missing' },
      { url: 'https://brewline.example/contact', ...okPage, otherPhones: ['0131 555 0199'], schema: 'differs', schemaDiffers: ['telephone 0131 555 0199'] },
      { url: 'https://brewline.example/about', ...okPage },
      { url: 'https://brewline.example/visit', ...okPage, status: 0, showsAddress: false },
    ],
    mapPack: [
      {
        query: 'espresso machine repair leith',
        ownRank: null,
        listings: [
          { name: 'Steamwell', rank: 1, reviews: 210, own: false },
          { name: 'Cuppa & Co', rank: 2, reviews: 95, own: false },
        ],
      },
      {
        query: 'coffee shop leith',
        ownRank: 5,
        listings: [
          { name: 'Steamwell', rank: 1, reviews: 210, own: false },
          { name: 'Brewline', rank: 5, reviews: 12, own: true },
        ],
      },
    ],
  };

  const g = graph();
  ingestLocalSnapshot(g, 'example-site', snap, maps);
  const ds = synthesizeLocalDecisions(g, meta.window.id);
  const by = (t: string) => ds.filter((d) => d.tactic === t);

  it('files one nap-fix per page that disagrees, none for clean or unreachable pages', () => {
    expect(by('nap-fix').map((d) => d.target)).toEqual(['https://brewline.example/contact']);
    expect(by('nap-fix')[0]!.score).toBe(0.8);
    expect(by('nap-fix')[0]!.reasons.join(' ')).toContain('0131 555 0199');
  });
  it('asks for LocalBusiness markup on the home page only', () => {
    expect(by('schema-markup').map((d) => d.target)).toEqual(['https://brewline.example/']);
  });
  it('files one profile action carrying every map query it would move', () => {
    const [p, ...rest] = by('directory-listing');
    expect(rest).toEqual([]);
    expect(p!.target).toBe(BUSINESS_PROFILE_URL);
    expect(p!.reasons).toHaveLength(2);
    expect(p!.subjectId).toBe(brandOntId('brewline'));
  });
  it('asks for reviews when ours are under half the rivals\' median', () => {
    expect(by('review-request')).toHaveLength(1);
    expect(by('review-request')[0]!.title).toContain('12 against a median of 210');
  });
  it('uses only tactics in the closed list, each under its own kind', () => {
    for (const d of ds) expect(kindOf(d.tactic!)).toBe(d.kind);
  });
  it('links rivals that show in the map results', () => {
    expect(g.linksOfType('about').some((l) => l.to === brandOntId('steamwell'))).toBe(true);
  });
});

describe('store rules', () => {
  const snap: StoreSnapshot = {
    meta,
    pages: [
      { url: 'https://brewline.example/products/compact', status: 200, name: 'Brewline Compact', price: '449.00', currency: 'GBP', availability: 'InStock', issues: [] },
      { url: 'https://brewline.example/products/duo', status: 200, name: 'Brewline Duo', price: '699.00', currency: null, availability: null, issues: ['no-currency', 'no-availability'] },
      { url: 'https://brewline.example/products/grinder', status: 200, name: null, price: null, currency: null, availability: null, issues: ['no-product-markup'] },
      { url: 'https://brewline.example/products/gone', status: 404, name: null, price: null, currency: null, availability: null, issues: ['no-product-markup'] },
    ],
    shopping: [
      {
        query: 'compact espresso machine',
        surface: 'google-shopping',
        ownRank: null,
        listings: [
          { title: 'Steamwell Mini', rank: 1, seller: 'Steamwell', own: false },
          { title: 'Grindhouse One', rank: 2, seller: 'Grindhouse', own: false },
        ],
      },
      { query: 'brewline duo', surface: 'google-shopping', ownRank: 1, listings: [{ title: 'Brewline Duo', rank: 1, seller: 'Brewline', own: true }] },
    ],
  };
  const g = graph();
  ingestStoreSnapshot(g, 'example-site', snap, maps);
  const ds = synthesizeStoreDecisions(g, meta.window.id);
  const by = (t: string) => ds.filter((d) => d.tactic === t);

  it('files one schema-markup per incomplete product page, missing markup first', () => {
    const s = by('schema-markup').sort((a, b) => b.score - a.score);
    expect(s.map((d) => d.target)).toEqual(['https://brewline.example/products/grinder', 'https://brewline.example/products/duo']);
    expect(s[1]!.title).toContain('Offer with no priceCurrency');
  });
  it('files one product-feed action for the queries where rivals show and we do not', () => {
    const [f, ...rest] = by('product-feed');
    expect(rest).toEqual([]);
    expect(f!.target).toBe(MERCHANT_CENTER_URL);
    expect(f!.reasons).toHaveLength(1);
    expect(f!.kind).toBe('technical');
  });
  it('uses only tactics in the closed list, each under its own kind', () => {
    for (const d of ds) expect(kindOf(d.tactic!)).toBe(d.kind);
  });
});
