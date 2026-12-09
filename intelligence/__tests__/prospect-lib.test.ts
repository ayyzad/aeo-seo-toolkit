import { describe, it, expect } from 'vitest';
import { buildProspectRows, prospectAngle, resourceQueries } from '../prospect-lib.js';
import type { CitationTarget } from '../aeo/citation-targets.js';

const t = (over: Partial<CitationTarget> & Pick<CitationTarget, 'domain'>): CitationTarget => ({
  missedPrompts: 1,
  promptIds: ['p'],
  examplePrompt: 'best espresso machines',
  alsoOnWins: 0,
  ...over,
});

describe('prospectAngle', () => {
  it('calls out repeat sources vs one-offs', () => {
    expect(prospectAngle(t({ domain: 'a.com', missedPrompts: 4 }))).toMatch(/Repeat/);
    expect(prospectAngle(t({ domain: 'a.com', alsoOnWins: 2 }))).toMatch(/already cite/);
    expect(prospectAngle(t({ domain: 'a.com' }))).toMatch(/One-off/);
  });
});

describe('resourceQueries', () => {
  it('builds resource and best queries', () => {
    expect(resourceQueries('best espresso machines?')).toEqual([
      'espresso machines resources',
      'best espresso machines',
    ]);
  });
});

describe('buildProspectRows', () => {
  it('attaches backlink numbers when present', () => {
    const rows = buildProspectRows(
      [t({ domain: 'coffeereviews.example', missedPrompts: 3 })],
      new Map([['coffeereviews.example', { target: 'coffeereviews.example', rank: 400, backlinks: 1, referringDomains: 80, referringMainDomains: 70 }]]),
      new Map([['coffeereviews.example', ['https://coffeereviews.example/best-espresso']]]),
    );
    expect(rows[0].referringDomains).toBe(80);
    expect(rows[0].resourceUrls).toHaveLength(1);
  });
});
