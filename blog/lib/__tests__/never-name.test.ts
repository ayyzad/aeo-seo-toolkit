import { describe, expect, it } from 'vitest';
import { companyProblems, isCitable, namedCompanies, neverNameRule } from '../never-name.js';

const NAMES = ['Acmepanel', 'Rivalco', 'Dataworks', 'Shelf Metrics Inc', 'Panel Data'];

describe('namedCompanies', () => {
  it('finds a name ignoring case, in the list spelling', () => {
    expect(namedCompanies('Is acmepanel data worth it?', NAMES)).toEqual(['Acmepanel']);
  });

  it('matches whole words only', () => {
    expect(namedCompanies('Iris and a miriad of niqab', NAMES)).toEqual([]);
    expect(namedCompanies('Acmepanels', NAMES)).toEqual([]);
  });

  it('finds a name inside a URL slug and across a line break', () => {
    expect(namedCompanies('[more](/blog/acmepanel-data)', NAMES)).toEqual(['Acmepanel']);
    expect(namedCompanies('Shelf\nMetrics Inc and panel  data', NAMES)).toEqual(['Shelf Metrics Inc', 'Panel Data']);
  });

  it('returns nothing when the list is empty or absent', () => {
    expect(namedCompanies('Acmepanel', [])).toEqual([]);
    expect(namedCompanies('Acmepanel')).toEqual([]);
  });
});

describe('companyProblems', () => {
  it('is empty for clean text', () => {
    expect(companyProblems('The big syndicated data providers charge five figures.', NAMES)).toEqual([]);
  });

  it('names every company found in one problem', () => {
    const problems = companyProblems('Acmepanel and Rivalco sell it.', NAMES);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('Acmepanel, Rivalco');
  });
});

describe('neverNameRule', () => {
  it('lists the names', () => {
    expect(neverNameRule(NAMES)).toContain('Acmepanel, Rivalco, Dataworks, Shelf Metrics Inc, Panel Data');
  });

  it('is empty without a list', () => {
    expect(neverNameRule([])).toBe('');
    expect(neverNameRule()).toBe('');
  });
});

describe('isCitable', () => {
  it('refuses a source on a listed company\'s site', () => {
    expect(isCitable('https://www.acmepanel.com/intelligence/', NAMES)).toBe(false);
    expect(isCitable('https://www.cpgscout.ai/blog/x', ['CPGScout'])).toBe(false);
  });

  it('allows other sources, and every source when there is no list', () => {
    expect(isCitable('https://www.ietf.org/rfc/rfc9110', NAMES)).toBe(true);
    expect(isCitable('https://www.acmepanel.com/', [])).toBe(true);
    expect(isCitable('https://www.acmepanel.com/')).toBe(true);
  });
});

describe('registry competitors', () => {
  const pour = { name: 'Pour', exact: true as const, domains: ['gopour.example'] };
  it('match as written, so the plain word does not trip them', () => {
    expect(namedCompanies('a slow pour, then a stir', [pour])).toEqual([]);
    expect(namedCompanies('apps like Pour read machine logs', [pour])).toEqual(['Pour']);
  });
  it('their own sites are never cited, but a page that only uses the word is', () => {
    expect(isCitable('https://www.gopour.example/blog/x', [pour])).toBe(false);
    expect(isCitable('https://help.gopour.example/x', [pour])).toBe(false);
    expect(isCitable('https://example.com/pour-recipes', [pour])).toBe(true);
  });
  it('the prompt rule lists them by name', () => {
    expect(neverNameRule(['Acmepanel', pour])).toContain('Acmepanel, Pour');
  });
});
