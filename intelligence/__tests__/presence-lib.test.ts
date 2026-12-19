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
