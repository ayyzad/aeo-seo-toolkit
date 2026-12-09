import { afterEach, describe, expect, it, vi } from 'vitest';
import { getContentTypeConfig, getSite, listSites, loadSiteBrandKit, loadSiteKnowledgeBase } from '../registry.js';
import { SITES } from '../../../sites/index.js';
import exampleConfig from '../../../sites/example-site/site.config.js';

/**
 * Site configs read env only through getters, so importing them (which the registry does
 * eagerly) must never throw: a missing key only surfaces when that site's analytics or output
 * config is actually used.
 */

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('site registry', () => {
  it('lists the sites in sites/index.ts', () => {
    expect(listSites()).toEqual(Object.keys(SITES));
    expect(listSites()).toContain('example-site');
  });

  it('returns the registered config object', () => {
    expect(getSite('example-site')).toBe(exampleConfig);
  });

  it('names the available sites in the unknown-site error', () => {
    expect(() => getSite('nope')).toThrow(`Unknown site: "nope". Available: ${listSites().join(', ')}`);
  });

  it('every registered site id matches its registry key', () => {
    for (const [key, site] of Object.entries(SITES)) expect(site.id).toBe(key);
  });

  it('looks up content types and names the choices when one is unknown', () => {
    const site = getSite('example-site');
    expect(getContentTypeConfig(site, 'guides').name).toBe('guides');
    expect(() => getContentTypeConfig(site, 'nope')).toThrow('Available: guides, comparisons, hub-article');
  });

  it('loads the example site brand kit and knowledge base from its folder', () => {
    expect(loadSiteBrandKit('example-site')).toBeTruthy();
    expect(loadSiteKnowledgeBase('example-site')).toBeTruthy();
  });
});

describe('example site config', () => {
  it('identity comes from the site itself', () => {
    expect(exampleConfig.displayName).toBe('Brewline');
    expect(exampleConfig.domain).toBe('brewline.example');
    expect(exampleConfig.contentTypes.map((c) => c.name)).toEqual(['guides', 'comparisons', 'hub-article']);
    expect(exampleConfig.aeoEnabled).toBe(true);
    expect(exampleConfig.aeoAccuracy?.positiveSignals).toContain('espresso');
    expect(exampleConfig.output.kind).toBe('markdown');
  });

  it('analytics defaults', () => {
    const a = getSite('example-site').analytics;
    expect(a.primaryKeyEvent).toBe('purchase');
    expect(a.gscSiteUrl).toBe('sc-domain:brewline.example');
    expect(a.ga4PropertyId).toBe('');
    expect(a.storeCountries).toEqual(['usa', 'can']);
    expect(a.brandTerms).toEqual(['brewline']);
  });

  it('analytics reads the EXAMPLE_ env names live', () => {
    vi.stubEnv('EXAMPLE_GSC_SITE_URL', 'sc-domain:example.org');
    vi.stubEnv('EXAMPLE_GA4_PROPERTY_ID', '123456');
    vi.stubEnv('EXAMPLE_GA4_PRIMARY_KEY_EVENT', 'checkout_started');
    const a = getSite('example-site').analytics;
    expect(a.gscSiteUrl).toBe('sc-domain:example.org');
    expect(a.ga4PropertyId).toBe('123456');
    expect(a.primaryKeyEvent).toBe('checkout_started');
  });
});
