import { describe, it, expect } from 'vitest';
import { findUncitedClaims, matchQuality, brandsIn } from '../claims.js';
import { planResearchQuery, isScrapeCandidate } from '../research-query.js';

describe('findUncitedClaims', () => {
  const brands = ['Steamwell', 'Cuppa & Co', 'Grindhouse', 'Brewline'];

  it('keeps a named entity + quantity claim with de-duplicated entities and no bare years', () => {
    const [claim] = findUncitedClaims('Starbucks members redeemed 30 million stars in 2024, according to the company.', brands);
    expect(claim.names).toEqual(['Starbucks']);
    expect(claim.quantities).toEqual(['30 million']);
    expect(claim.entities).toHaveLength(2);
  });

  it('recognises brands compromise has no entity for', () => {
    const claims = findUncitedClaims('In 2025, Steamwell sold $3.2 billion in machines through its retail partners.', brands);
    expect(claims).toHaveLength(1);
    expect(claims[0].names).toEqual(['Steamwell']);
    expect(claims[0].quantities).toEqual(['$3.2 billion']);
  });

  it('drops year-only quantities and linked sentences', () => {
    expect(findUncitedClaims('Grindhouse launched its grinder in 2017 to great fanfare.', brands)).toEqual([]);
    expect(findUncitedClaims('[Steamwell](https://steamwell.example) sold $2 billion of machines across its retail partners.', brands)).toEqual([]);
  });
});

describe('matchQuality', () => {
  const claim = { names: ['Starbucks'], quantities: ['30 million'] };
  it('requires both a name and a quantity on the page', () => {
    expect(matchQuality(claim, 'Starbucks has 30 million members').supports).toBe(true);
    expect(matchQuality(claim, 'About 30 million people drink espresso').supports).toBe(false); // number alone
    expect(matchQuality(claim, 'Starbucks opened a new store').supports).toBe(false); // name alone
    expect(matchQuality(claim, 'starbucks reported 30,000,000 members').supports).toBe(true); // normalized number
  });
});

describe('brandsIn', () => {
  it('is word-bounded and case-insensitive', () => {
    expect(brandsIn('steamwell vs Cuppa & Co', ['Steamwell', 'Cuppa & Co', 'Cuppa'])).toEqual(['Steamwell', 'Cuppa & Co', 'Cuppa']);
    expect(brandsIn('steamwellesque', ['Steamwell'])).toEqual([]);
  });
});

describe('planResearchQuery', () => {
  it('uses web search with keywords when a braindump joined its questions', () => {
    const plan = planResearchQuery({ keywords: 'espresso machines', questions: 'Q1? | Q2? | Q3?', topics: 'grinders' }, 'fb');
    expect(plan).toEqual({ query: 'espresso machines', news: false });
  });
  it('falls back to the first question when there are no keywords', () => {
    expect(planResearchQuery({ questions: 'What is X? | Why Y?', topics: 't' }, 'fb').query).toBe('What is X?');
  });
  it('uses news only for brand/topic-only runs', () => {
    expect(planResearchQuery({ brands: 'Steamwell', topics: 'recall' }, 'fb')).toEqual({ query: 'Steamwell recall', news: true });
    expect(planResearchQuery({ keywords: 'espresso machines', topics: 'x' }, 'fb').news).toBe(false);
  });
  it('prefers a single question over keywords (PAA-friendly)', () => {
    expect(planResearchQuery({ keywords: 'k', questions: 'What is a portafilter?' }, 'fb').query).toBe('What is a portafilter?');
  });
});

describe('isScrapeCandidate', () => {
  it('skips own domain and UGC hosts', () => {
    expect(isScrapeCandidate('https://www.example.org/x', ['brewline.example'])).toBe(true);
    expect(isScrapeCandidate('https://brewline.example/blog/x', ['brewline.example'])).toBe(false);
    expect(isScrapeCandidate('https://www.reddit.com/r/x', [])).toBe(false);
    expect(isScrapeCandidate('not a url', [])).toBe(false);
  });
});
