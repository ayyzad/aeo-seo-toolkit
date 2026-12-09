import { describe, it, expect } from 'vitest';
import {
  andFilterClauses,
  parseResearchTarget,
  rankedKeywordsScopeFilters,
  stripWww,
  type ResearchScope,
} from '../dataforseo-scope.js';

describe('parseResearchTarget', () => {
  it('parses a domain with no path as subdomains (Labs default)', () => {
    expect(parseResearchTarget({ domain: 'brewline.example' })).toEqual({
      hostname: 'brewline.example',
      path: '/',
      scope: 'subdomains',
    });
  });

  it('strips www and scheme', () => {
    expect(parseResearchTarget({ domain: 'https://www.brewline.example' }).hostname).toBe(
      'brewline.example',
    );
  });

  it('infers exact_url from a page URL', () => {
    const t = parseResearchTarget({
      url: 'https://brewline.example/blog/best-espresso-machines-under-500',
    });
    expect(t.scope).toBe('exact_url');
    expect(t.path).toBe('/blog/best-espresso-machines-under-500');
    expect(t.hostname).toBe('brewline.example');
  });

  it('infers subfolder from --path', () => {
    const t = parseResearchTarget({ domain: 'brewline.example', path: 'blog' });
    expect(t.scope).toBe('subfolder');
    expect(t.path).toBe('/blog');
  });

  it('rejects an unknown scope', () => {
    expect(() =>
      parseResearchTarget({ domain: 'brewline.example', scope: 'pages' as ResearchScope }),
    ).toThrow(/Unknown research scope/);
  });

  it('honours an explicit scope over inference', () => {
    const t = parseResearchTarget({
      url: 'https://brewline.example/blog/foo',
      scope: 'subfolder',
    });
    expect(t.scope).toBe('subfolder');
    expect(t.path).toBe('/blog/foo');
  });
});

describe('rankedKeywordsScopeFilters', () => {
  it('adds nothing for subdomains (current keyword-intel behaviour)', () => {
    expect(
      rankedKeywordsScopeFilters({
        hostname: 'brewline.example',
        path: '/',
        scope: 'subdomains',
      }),
    ).toEqual([]);
  });

  it('pins hostname for domain scope', () => {
    const f = rankedKeywordsScopeFilters({
      hostname: 'brewline.example',
      path: '/',
      scope: 'domain',
    });
    expect(f).toEqual([
      ['ranked_serp_element.serp_item.domain', 'in', ['brewline.example', 'www.brewline.example']],
    ]);
  });

  it('ANDs host pin with path prefix for subfolder', () => {
    const f = rankedKeywordsScopeFilters({
      hostname: 'brewline.example',
      path: '/blog',
      scope: 'subfolder',
    });
    expect(f[0]).toEqual([
      'ranked_serp_element.serp_item.domain',
      'in',
      ['brewline.example', 'www.brewline.example'],
    ]);
    const pathGroup = f[1] as unknown[];
    expect(pathGroup[0]).toEqual(['ranked_serp_element.serp_item.relative_url', '=', '/blog']);
    expect(pathGroup).toContain('or');
  });
});

describe('andFilterClauses', () => {
  it('returns a single clause unchanged', () => {
    expect(andFilterClauses([['a', '>', 0]])).toEqual(['a', '>', 0]);
  });

  it('joins with and and skips empties', () => {
    expect(andFilterClauses([['a', '>', 0], [], ['b', '=', 1]])).toEqual([
      ['a', '>', 0],
      'and',
      ['b', '=', 1],
    ]);
  });
});

describe('stripWww', () => {
  it('is case-insensitive', () => {
    expect(stripWww('WWW.Example.com')).toBe('example.com');
  });
});
