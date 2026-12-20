import { describe, expect, it } from 'vitest';
import { brandFromMeta, metaFromHtml, nameFromDomain } from '../infer.js';

describe('setup: brand from the home page', () => {
  it('prefers og:site_name, and keeps the first sentence of the description', () => {
    const r = brandFromMeta('brewline.example', {
      siteName: 'Brewline',
      title: 'Home espresso machines | Brewline',
      description: 'Brewline makes compact home espresso machines. Free shipping over $50.',
    });
    expect(r).toEqual({ brandName: 'Brewline', about: 'Brewline makes compact home espresso machines.', from: 'page' });
  });

  it('takes the title segment that matches the domain', () => {
    expect(brandFromMeta('brewline.example', { title: 'Espresso at home, done right – Brewline' }).brandName).toBe('Brewline');
    expect(brandFromMeta('steam-well.example', { title: 'SteamWell: Milk frothers' }).brandName).toBe('SteamWell');
  });

  it('falls back to the domain and a placeholder the agent must replace when the page says nothing', () => {
    const r = brandFromMeta('my-shop.co.uk', {});
    expect(r.brandName).toBe('My Shop');
    expect(r.about).toMatch(/^TODO: /);
    expect(r.from).toBe('domain');
    expect(nameFromDomain('www.brewline.example')).toBe('Brewline');
  });

  it('reads meta tags in either attribute order and decodes entities', () => {
    const html = `<html><head><title>Brewline &amp; Co | Espresso</title>
      <meta content="Brewline &amp; Co" property="og:site_name">
      <meta name="description" content="Espresso machines for small kitchens, sold direct.">
      </head></html>`;
    expect(metaFromHtml(html)).toEqual({ siteName: 'Brewline & Co', title: 'Brewline & Co | Espresso', description: 'Espresso machines for small kitchens, sold direct.' });
  });
});
