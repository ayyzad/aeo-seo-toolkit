import { describe, it, expect } from 'vitest';
import {
  pageIdFromSlug,
  pageIdFromUrlOrPath,
  blogPathFromPageId,
  blogUrlFromPageId,
  queryIdFromText,
  windowIdFromRange,
  parseWindowId,
  opportunityIdOf,
} from '../ids.js';

describe('pageIdFromSlug / pageIdFromUrlOrPath', () => {
  it('normalizes bare slugs', () => {
    expect(pageIdFromSlug('Best-Espresso-Machines')).toBe('best-espresso-machines');
    expect(pageIdFromSlug('/blog/best-espresso-machines/')).toBe('best-espresso-machines');
  });

  it('extracts from full GSC URLs', () => {
    expect(
      pageIdFromUrlOrPath('https://brewline.example/blog/best-espresso-machines?x=1'),
    ).toBe('best-espresso-machines');
  });

  it('extracts from GA4 paths', () => {
    expect(pageIdFromUrlOrPath('/blog/how-to-descale-an-espresso-machine')).toBe(
      'how-to-descale-an-espresso-machine',
    );
  });

  it('rejects non-blog paths when blogOnly', () => {
    expect(pageIdFromUrlOrPath('/pricing', { blogOnly: true })).toBe('');
    expect(pageIdFromUrlOrPath('https://brewline.example/faq', { blogOnly: true })).toBe('');
  });
});

describe('blogPathFromPageId / blogUrlFromPageId', () => {
  it('builds path and url', () => {
    expect(blogPathFromPageId('my-post')).toBe('/blog/my-post');
    expect(blogUrlFromPageId('my-post', 'brewline.example')).toBe(
      'https://brewline.example/blog/my-post',
    );
  });
});

describe('queryIdFromText', () => {
  it('collapses whitespace and lowercases', () => {
    expect(queryIdFromText('  Machines  Like  Steamwell  ')).toBe('machines like steamwell');
  });
});

describe('windowIdFromRange', () => {
  it('builds and parses window ids', () => {
    const id = windowIdFromRange('2026-07-06', '2026-08-03');
    expect(id).toBe('2026-07-06_2026-08-03');
    expect(parseWindowId(id)).toEqual({
      startDate: '2026-07-06',
      endDate: '2026-08-03',
    });
  });

  it('rejects inverted ranges', () => {
    expect(() => windowIdFromRange('2026-08-03', '2026-07-06')).toThrow();
  });
});

describe('opportunityIdOf', () => {
  it('includes page, type, window', () => {
    expect(opportunityIdOf('my-post', 'ctr-waste', '2026-07-06_2026-08-03')).toBe(
      'my-post:ctr-waste:2026-07-06_2026-08-03',
    );
  });
});
