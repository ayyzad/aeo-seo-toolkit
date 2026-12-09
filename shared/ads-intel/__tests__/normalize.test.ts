import { describe, it, expect } from 'vitest';
import {
  normalizeMetaAd,
  normalizeGoogleAd,
  buildCompetitiveThemes,
  deriveAdAngles,
  adBelongsToAdvertiser,
  type ThemeMatcher,
} from '../normalize.js';
import { loadOntologyMaps, matchThemes } from '../../../ontology/maps.js';
import type { AdsIntelAdvertiser } from '../types.js';

// Theme codes come from the example site's themes.json, never from the normalizer.
const maps = loadOntologyMaps('example-site');
const themes: ThemeMatcher = (text) => matchThemes(maps, text);

const steamwell: AdsIntelAdvertiser = {
  id: 'steamwell',
  name: 'Steamwell',
  role: 'competitor',
};

const cuppa: AdsIntelAdvertiser = {
  id: 'cuppa-and-co',
  name: 'Cuppa',
  role: 'competitor',
  domains: ['cuppaco.example'],
  urlHints: ['com.cuppaco.shop'],
};

describe('normalizeMetaAd', () => {
  it('extracts copy and the site-defined themes', () => {
    const ad = normalizeMetaAd(
      {
        ad_archive_id: '111',
        snapshot: {
          title: 'The home espresso machine that pulls café shots',
          body: 'Pre-infusion and a built-in burr grinder, ready in 90 seconds.',
          cta_text: 'Shop now',
          link_url: 'https://steamwell.example/pro',
        },
      },
      steamwell,
      themes,
    );
    expect(ad).toBeTruthy();
    expect(ad!.platform).toBe('meta');
    expect(ad!.themes).toEqual(expect.arrayContaining(['machines', 'technique', 'grinders']));
  });

  it('assigns no themes without a matcher: codes are never built in', () => {
    const ad = normalizeMetaAd({ id: 'x', snapshot: { title: 'Espresso machine sale' } }, steamwell);
    expect(ad!.themes).toEqual([]);
  });

  it('drops rows with no copy and no landing page', () => {
    expect(normalizeMetaAd({ id: 'empty', snapshot: {} }, steamwell, themes)).toBeNull();
  });
});

describe('normalizeGoogleAd', () => {
  it('maps transparency fields', () => {
    const ad = normalizeGoogleAd(
      {
        creativeId: 'g1',
        headline: 'Fresh beans on subscription',
        description: 'A grinder-ready roast every two weeks.',
        landingPage: 'https://grindhouse.example',
      },
      { id: 'grindhouse', name: 'Grindhouse', role: 'competitor' },
      themes,
    );
    expect(ad!.platform).toBe('google');
    expect(ad!.themes).toEqual(expect.arrayContaining(['beans', 'grinders']));
  });
});

describe('adBelongsToAdvertiser', () => {
  it('keeps the brand domain and app-package landings and drops keyword noise', () => {
    const good = normalizeMetaAd(
      {
        id: 'good',
        snapshot: {
          title: 'Order from Cuppa',
          body: 'Beans and brewing gear',
          link_url: 'https://play.google.com/store/apps/details?id=com.cuppaco.shop',
        },
      },
      cuppa,
    )!;
    const alsoGood = normalizeMetaAd(
      { id: 'good2', snapshot: { title: 'Cuppa', link_url: 'https://www.cuppaco.example/app' } },
      cuppa,
    )!;
    const noise = normalizeMetaAd(
      {
        id: 'noise',
        snapshot: {
          title: 'A proper cuppa and a biscuit',
          link_url: 'https://tea-biscuits.example/products/cuppa-gift-tin',
        },
      },
      cuppa,
    )!;
    expect(adBelongsToAdvertiser(good, cuppa)).toBe(true);
    expect(adBelongsToAdvertiser(alsoGood, cuppa)).toBe(true);
    expect(adBelongsToAdvertiser(noise, cuppa)).toBe(false);
  });

  it('never treats the stamped config label as evidence (multi-word advertisers)', () => {
    const adv = { id: 'steamwell', name: 'Steamwell Coffee', domains: ['steamwell.example'] };
    const own = { id: 'brewline', name: 'Brewline Espresso', domains: ['brewline.example'], role: 'own' as const };
    const game = normalizeMetaAd(
      {
        id: 'g',
        snapshot: {
          title: 'Level Up Heroes',
          body: 'Play now',
          link_url: 'https://play.google.com/store/apps/details?id=com.herowars',
          page_name: 'Hero Wars',
        },
      },
      adv,
    )!;
    expect(adBelongsToAdvertiser(game, adv)).toBe(false);
    expect(adBelongsToAdvertiser({ ...game, advertiserName: 'Brewline Espresso' }, own)).toBe(false);

    const storeListing = normalizeMetaAd(
      {
        id: 's',
        snapshot: {
          title: 'Order a shot from your phone',
          link_url: 'https://apps.apple.com/us/app/steamwell-coffee-orders/id1182474649',
          page_name: 'Steamwell',
        },
      },
      adv,
    )!;
    expect(adBelongsToAdvertiser(storeListing, adv)).toBe(true);

    const byPageName = normalizeMetaAd(
      { id: 'p', snapshot: { title: 'Pull a better shot', page_name: 'Steamwell Coffee' } },
      adv,
    )!;
    expect(adBelongsToAdvertiser(byPageName, adv)).toBe(true);

    const unrelatedLanding = normalizeMetaAd(
      { id: 'u', snapshot: { title: 'Steamwell Coffee style savings', link_url: 'https://dresses.example/' } },
      adv,
    )!;
    expect(adBelongsToAdvertiser(unrelatedLanding, adv)).toBe(false);
  });
});

describe('themes and angles', () => {
  const ads = [
    normalizeMetaAd({ id: '1', snapshot: { body: 'Dial in your grinder for the perfect shot' } }, steamwell, themes)!,
    normalizeMetaAd({ id: '2', snapshot: { body: 'A burr grinder that never clogs' } }, steamwell, themes)!,
    normalizeMetaAd({ id: '3', snapshot: { body: 'Beans delivered every two weeks' } }, steamwell, themes)!,
  ];

  it('rolls up competitive themes by code', () => {
    const rolled = buildCompetitiveThemes(ads);
    expect(rolled.find((t) => t.theme === 'grinders')?.count).toBe(2);
    expect(rolled.find((t) => t.theme === 'beans')?.count).toBe(1);
  });

  it('derives angles from the site themes: pushed themes to counter, untouched ones as open ground', () => {
    const rolled = buildCompetitiveThemes(ads);
    const angles = deriveAdAngles(ads, rolled, maps.themes);
    expect(angles.some((a) => a.includes('"Grinders"') && /counter-position/.test(a))).toBe(true);
    // No ad touches "Technique" or "Espresso machines": open ground, named from themes.json.
    expect(angles.some((a) => a.includes('"Technique"') && /open ground/.test(a))).toBe(true);
  });

  it('asks for more ads when there is nothing to say', () => {
    expect(deriveAdAngles([], [], maps.themes)[0]).toMatch(/Collect more ads/);
  });
});
