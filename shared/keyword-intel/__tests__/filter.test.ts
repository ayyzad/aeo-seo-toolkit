import { describe, it, expect } from 'vitest';
import { filterCategoryKeywords, isCategoryRelevantKeyword, isNavigationalKeyword, categoryRegexForLabs } from '../filter.js';
import { classifyQueryIntent, type IntentBrand } from '../intent.js';
import type { RankedKeyword } from '../../lib/dataforseo.js';

function kw(keyword: string, vol: number, rank: number): RankedKeyword {
  return {
    keyword,
    searchVolume: vol,
    cpc: null,
    competition: null,
    difficulty: null,
    intent: null,
    rankGroup: rank,
    rankAbsolute: rank,
    etv: null,
    url: null,
  };
}

const filter = {
  include: ['espresso machine', 'espresso', 'grinder', 'steamwell', 'cuppa & co', 'grindhouse', 'portafilter'],
  exclude: ['steam cleaner', 'near me', 'angle grinder'],
  labsRegexStems: [],
};

describe('isCategoryRelevantKeyword', () => {
  it('keeps keywords that name a theme or a brand', () => {
    expect(isCategoryRelevantKeyword('best espresso machine under 500', filter)).toBe(true);
    expect(isCategoryRelevantKeyword('burr grinders for espresso', filter)).toBe(true);
    expect(isCategoryRelevantKeyword('steamwell alternatives', filter)).toBe(true);
    expect(isCategoryRelevantKeyword('how to clean a portafilter', filter)).toBe(true);
  });

  it('drops keywords with an excluded term or no category term', () => {
    expect(isCategoryRelevantKeyword('steam cleaner for floors', filter)).toBe(false);
    expect(isCategoryRelevantKeyword('espresso bar near me', filter)).toBe(false);
    expect(isCategoryRelevantKeyword('angle grinder disc', filter)).toBe(false);
    expect(isCategoryRelevantKeyword('free trial streaming', filter)).toBe(false);
  });

  it('matches on word boundaries instead of substrings', () => {
    expect(isCategoryRelevantKeyword('espressos', filter)).toBe(true); // plural of the last word
    expect(isCategoryRelevantKeyword('steamwells', filter)).toBe(true);
    expect(isCategoryRelevantKeyword('nonespresso blends', filter)).toBe(false);
    expect(isCategoryRelevantKeyword('grindhousefoo', filter)).toBe(false);
  });

  it('drops a competitor\'s own support and corporate traffic', () => {
    expect(isCategoryRelevantKeyword('steamwell login', filter)).toBe(false);
    expect(isCategoryRelevantKeyword('customer service for steamwell', filter)).toBe(false);
    expect(isCategoryRelevantKeyword('cuppa & co careers', filter)).toBe(false);
    expect(isCategoryRelevantKeyword('grindhouse logo png', filter)).toBe(false);
    expect(isNavigationalKeyword('grindhouse reddit')).toBe(true);
    expect(isNavigationalKeyword('grindhouse alternatives')).toBe(false);
  });

  it('keeps bare brand names (competitor footholds)', () => {
    expect(isCategoryRelevantKeyword('steamwell', filter)).toBe(true);
  });

  it('keeps every non-navigational keyword when the site has no filter', () => {
    expect(isCategoryRelevantKeyword('anything at all')).toBe(true);
    expect(isCategoryRelevantKeyword('anything login')).toBe(false);
    expect(isCategoryRelevantKeyword('   ')).toBe(false);
  });
});

describe('filterCategoryKeywords', () => {
  it('filters and re-ranks by relevance', () => {
    const input = [
      kw('free trial streaming', 1_500_000, 18),
      kw('best espresso machine under 500', 5_400, 9),
      kw('espresso grinder with scale', 500, 5),
      kw('angle grinder disc', 450_000, 14),
      kw('steamwell', 60_500, 1),
      kw('espresso bar near me', 27_100, 8),
    ];
    const keys = filterCategoryKeywords(input, { limit: 10, filter }).map((k) => k.keyword);
    expect(keys).toContain('best espresso machine under 500');
    expect(keys).toContain('espresso grinder with scale');
    expect(keys).toContain('steamwell');
    expect(keys).not.toContain('free trial streaming');
    expect(keys).not.toContain('angle grinder disc');
    expect(keys).not.toContain('espresso bar near me');
  });
});

describe('categoryRegexForLabs', () => {
  it('is a single alternation built from the filter terms', () => {
    const re = new RegExp(categoryRegexForLabs(filter), 'i');
    expect('best espresso machine').toMatch(re);
    expect('steamwell alternatives').toMatch(re);
    expect('cuppa & co descaler').toMatch(re);
    expect('free trial streaming').not.toMatch(re);
  });

  it('prefers explicit stems and is empty without a filter', () => {
    expect(categoryRegexForLabs({ include: ['a'], labsRegexStems: ['cof+ee'] })).toBe('(cof+ee)');
    expect(categoryRegexForLabs(null)).toBe('');
  });
});

describe('classifyQueryIntent', () => {
  const brands: IntentBrand[] = [
    { name: 'Brewline', role: 'own', aliases: ['brewline', 'brewline espresso'] },
    { name: 'Steamwell', role: 'competitor', aliases: ['steamwell', 'steam well'] },
    { name: 'Cuppa & Co', role: 'competitor', aliases: ['cuppa & co', 'cuppa'] },
    { name: 'Grindhouse', role: 'competitor', aliases: ['grindhouse'] },
  ];
  const intent = (q: string) => classifyQueryIntent(q, brands);

  it('marks a competitor\'s own name and app/login suffixes as navigational and unwinnable', () => {
    for (const q of ['steamwell', 'steamwell app', 'steamwell apps', 'steamwell application', 'grindhouse app', 'app grindhouse', 'cuppa review', 'grindhouse login', 'steamwell reddit', 'the steamwell website']) {
      const r = intent(q);
      expect(r.intent, q).toBe('navigational');
      expect(r.unwinnable, q).toBe(true);
    }
  });

  it('keeps comparison and question queries about a competitor winnable', () => {
    expect(intent('machines like steamwell')).toMatchObject({ intent: 'comparison', brand: 'Steamwell', unwinnable: false });
    expect(intent('steamwell alternatives')).toMatchObject({ intent: 'comparison', unwinnable: false });
    expect(intent('is steamwell worth it')).toMatchObject({ intent: 'informational', unwinnable: false });
    expect(intent('what is the catch with cuppa')).toMatchObject({ intent: 'informational', unwinnable: false });
    expect(intent('steamwell vs grindhouse')).toMatchObject({ intent: 'comparison' });
  });

  it('classifies our own brand and unbranded queries', () => {
    expect(intent('brewline espresso')).toMatchObject({ intent: 'branded', brandRole: 'own', unwinnable: false });
    expect(intent('best home espresso machine')).toMatchObject({ intent: 'generic', unwinnable: false });
    expect(intent('how long do espresso machines last')).toMatchObject({ intent: 'informational' });
    expect(intent('download coffee log')).toMatchObject({ intent: 'transactional' });
  });
});
