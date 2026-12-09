import { describe, it, expect } from 'vitest';
import { resolveAccounts, enabledAccounts, loadSocialRegistry } from '../registry.js';
import type { SocialRegistry } from '../types.js';

const registry: SocialRegistry = {
  actors: {
    instagram: 'apify/instagram-scraper',
    tiktok: 'clockworks/free-tiktok-scraper',
    facebook: 'apify/facebook-posts-scraper',
  },
  resultsLimit: 10,
  accounts: [
    {
      id: 'steamwell-instagram',
      role: 'competitor',
      platform: 'instagram',
      username: 'steamwell_coffee',
      brand: 'Steamwell',
      enabled: true,
    },
    {
      id: 'cuppaco-instagram',
      role: 'competitor',
      platform: 'instagram',
      username: 'cuppaco',
      brand: 'Cuppa & Co',
      enabled: false,
    },
  ],
};

describe('resolveAccounts', () => {
  it('matches by id, username, and brand', () => {
    expect(resolveAccounts(registry, ['steamwell-instagram'])[0].id).toBe('steamwell-instagram');
    expect(resolveAccounts(registry, ['@steamwell_coffee'])[0].id).toBe('steamwell-instagram');
    expect(resolveAccounts(registry, ['Steamwell'])[0].id).toBe('steamwell-instagram');
  });

  it('includes disabled accounts when explicitly selected', () => {
    const got = resolveAccounts(registry, ['cuppaco-instagram']);
    expect(got).toHaveLength(1);
    expect(got[0].enabled).toBe(false);
    expect(enabledAccounts(registry)).toHaveLength(1); // only steamwell enabled
  });

  it('throws on unknown selector', () => {
    expect(() => resolveAccounts(registry, ['nope'])).toThrow(/Unknown social account/);
  });

  it('dedupes repeated selectors', () => {
    expect(resolveAccounts(registry, ['steamwell-instagram', 'steamwell_coffee', 'Steamwell'])).toHaveLength(1);
  });
});

describe('the example site registry', () => {
  it('loads four fictional competitor handles in the shape the loader expects', () => {
    const reg = loadSocialRegistry('example-site');
    expect(reg.accounts).toHaveLength(4);
    expect(reg.accounts.every((a) => a.role === 'competitor' && a.enabled !== false)).toBe(true);
    expect(enabledAccounts(reg, { platform: 'tiktok' }).length).toBeGreaterThan(0);
    expect(reg.accounts.map((a) => a.brand)).toEqual(
      expect.arrayContaining(['Steamwell', 'Cuppa & Co', 'Grindhouse']),
    );
  });
});
