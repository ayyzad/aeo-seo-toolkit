import { describe, it, expect } from 'vitest';
import { metaPatchFor, pendingDraftEntries, type MetaOptimizationEntry } from '../optimize/meta-shared.js';

const entry = (o: Partial<MetaOptimizationEntry>): MetaOptimizationEntry => ({
  slug: 'slug',
  title: 'T',
  oldExcerpt: '',
  newExcerpt: null,
  date: '2026-08-01',
  classification: 'partial-match',
  recommendation: 'rewrite-meta',
  reasoning: '',
  gscAtOptimization: { impressions: 0, clicks: 0, ctr: 0, position: 0 },
  ...o,
});

describe('pendingDraftEntries', () => {
  it('keeps draft entries with a proposal and no publishedAt', () => {
    const log = [
      entry({ slug: 'a', appliedAs: 'draft', newTitle: 'New A' }),
      entry({ slug: 'b', appliedAs: 'draft', newTitle: 'New B', publishedAt: '2026-08-10' }),
      entry({ slug: 'c', appliedAs: 'live', newTitle: 'New C' }),
      entry({ slug: 'd', appliedAs: 'draft', newTitle: '  ', newExcerpt: null }),
      entry({ slug: 'e', appliedAs: 'draft', newExcerpt: 'Only excerpt' }),
    ];
    expect(pendingDraftEntries(log).map((e) => e.slug)).toEqual(['a', 'e']);
  });
});

describe('metaPatchFor', () => {
  it('trims and omits empty fields', () => {
    expect(metaPatchFor({ newTitle: '  New Title ', newExcerpt: null })).toEqual({ title: 'New Title' });
    expect(metaPatchFor({ newTitle: null, newExcerpt: ' x ' })).toEqual({ excerpt: 'x' });
    expect(metaPatchFor({ newTitle: '', newExcerpt: '' })).toEqual({});
  });
});
