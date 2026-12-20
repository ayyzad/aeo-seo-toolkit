import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLocalSnapshot, buildStoreSnapshot, writeSnapshot, type PageFetcher } from '../presence-lib.js';
import type { SiteConfig } from '../../shared/sites/types.js';

const site = {
  id: 'example-site',
  displayName: 'Brewline',
  domain: 'brewline.example',
  local: { address: '12 Harbour St', city: 'Leith', phone: '0131 555 0100', napPages: ['/', '/contact'] },
  store: { productPages: ['/products/compact'] },
} as unknown as SiteConfig;

const pages: Record<string, string> = {
  'https://brewline.example/': '<body>Brewline, 12 Harbour St, Leith. 0131 555 0100</body>',
  'https://brewline.example/products/compact': '<script type="application/ld+json">{"@type":"Product","name":"Compact"}</script>',
};
const fetcher: PageFetcher = async (url) => (pages[url] ? { status: 200, html: pages[url]! } : { status: 404, html: '' });
const now = new Date('2026-12-19T10:00:00Z');

describe('presence snapshots', () => {
  it('checks each configured page and leaves the paid part null', async () => {
    const s = await buildLocalSnapshot({ site, mapPages: [], fetcher, now });
    expect(s.meta.window.id).toBe('2026-12-19');
    expect(s.pages.map((p) => [p.url, p.status, p.showsPhone])).toEqual([
      ['https://brewline.example/', 200, true],
      ['https://brewline.example/contact', 404, false],
    ]);
    expect(s.mapPack).toBeNull();
    const st = await buildStoreSnapshot({ site, mapPages: [], fetcher, now });
    expect(st.pages[0]!.issues).toContain('no-offer');
    expect(st.shopping).toBeNull();
  });
  it('refuses a site with no local block or no product pages', async () => {
    const bare = { ...site, local: undefined, store: undefined } as unknown as SiteConfig;
    await expect(buildLocalSnapshot({ site: bare, mapPages: [], fetcher })).rejects.toThrow(/no `local` block/);
    await expect(buildStoreSnapshot({ site: bare, mapPages: [], fetcher })).rejects.toThrow(/no product pages/);
  });
  it('keeps the last good latest.json when no page loaded', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'presence-'));
    const good = await buildLocalSnapshot({ site, mapPages: [], fetcher, now });
    expect(writeSnapshot(dir, good).promoted).toBe(true);
    const down = await buildLocalSnapshot({ site, mapPages: [], fetcher: async () => ({ status: 0, html: '' }), now: new Date('2026-12-20T10:00:00Z') });
    expect(writeSnapshot(dir, down).promoted).toBe(false);
    expect(existsSync(join(dir, '2026-12-20.json'))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf-8')).meta.window.id).toBe('2026-12-19');
  });
});

describe('the paid half', () => {
  it('plans, skips and collects map and shopping results', async () => {
    const { mapPackPlan, shoppingPlan, collectMapPack, collectShopping } = await import('../presence-lib.js');
    const { useAlexandriaFetch } = await import('../../shared/lib/alexandria.js');
    const saved = process.env.FIRECRAWL_API_KEY;
    process.env.FIRECRAWL_API_KEY = 'test-key';
    try {
      const s = { ...site, local: { ...site.local!, mapsQueries: ['coffee leith', 'espresso repair leith'] }, store: { shoppingQueries: ['compact espresso'] } } as SiteConfig;
      expect(mapPackPlan(site).skip).toMatch(/no local.mapsQueries/);
      expect(mapPackPlan(s, true)).toMatchObject({ skip: '--free', credits: 20 });
      const plan = mapPackPlan(s);
      expect(plan).toMatchObject({ skip: null, credits: 20 });
      useAlexandriaFetch(async (body: any) => ({
        status: 200,
        json: { data: { alexandria: body.alexandria.map((c: any) => (c.options.query === 'coffee leith' ? { data: { results: [{ name: 'Steamwell' }, { name: 'Brewline', phone: '0131 555 0100' }] } } : c.capability === 'search/google' ? { data: { shoppingCards: [{ title: 'Steamwell Mini', seller: 'Steamwell' }] } } : { error: { message: 'timeout' } })) } },
      }));
      const warnings: string[] = [];
      const maps = await collectMapPack(s, plan, (m) => warnings.push(m));
      expect(maps).toEqual([expect.objectContaining({ query: 'coffee leith', ownRank: 2 })]);
      expect(warnings).toEqual(['Map results for "espresso repair leith" failed: timeout']);
      const shop = await collectShopping(s, shoppingPlan(s), ['Brewline']);
      expect(shop[0]).toMatchObject({ query: 'compact espresso', ownRank: null, listings: [expect.objectContaining({ seller: 'Steamwell' })] });
    } finally {
      useAlexandriaFetch();
      if (saved === undefined) delete process.env.FIRECRAWL_API_KEY;
      else process.env.FIRECRAWL_API_KEY = saved;
    }
  });
});
