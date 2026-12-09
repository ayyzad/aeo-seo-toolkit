import { describe, it, expect } from 'vitest';
import {
  collectTargetPhrases,
  parseKeywordList,
  scoreOpportunity,
  scoreTargetKeywords,
  volumeDemand,
} from '../metrics.js';

describe('parseKeywordList', () => {
  it('splits on commas and semicolons', () => {
    expect(parseKeywordList('espresso machines, milk frothers; steamwell alternative')).toEqual([
      'espresso machines',
      'milk frothers',
      'steamwell alternative',
    ]);
  });
});

describe('scoreOpportunity', () => {
  it('rewards volume and penalises difficulty', () => {
    const easy = scoreOpportunity({ searchVolume: 2000, difficulty: 20, intent: 'commercial' });
    const hard = scoreOpportunity({ searchVolume: 2000, difficulty: 90, intent: 'informational' });
    expect(easy).toBeGreaterThan(hard);
  });

  it('still counts ease when volume is 0 (easy but no demand)', () => {
    expect(volumeDemand(0)).toBe(0);
    expect(scoreOpportunity({ searchVolume: 0, difficulty: 10, intent: null })).toBeCloseTo(0.315, 5);
  });
});

describe('scoreTargetKeywords', () => {
  it('picks the highest-opportunity phrase as primary', () => {
    const scored = scoreTargetKeywords([
      { keyword: 'head term', searchVolume: 50000, difficulty: 95, intent: 'informational', cpc: null },
      { keyword: 'long tail', searchVolume: 400, difficulty: 25, intent: 'commercial', cpc: null },
    ]);
    expect(scored.primary?.keyword).toBe('long tail');
    expect(scored.opportunity).toBeGreaterThan(0);
  });
});

describe('collectTargetPhrases', () => {
  it('adds the question when it is not already a keyword', () => {
    expect(collectTargetPhrases('espresso machines', 'machines like steamwell that heat up fast')).toEqual([
      'espresso machines',
      'machines like steamwell that heat up fast',
    ]);
  });
});
