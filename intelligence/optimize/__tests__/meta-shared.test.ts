import { describe, it, expect } from 'vitest';
import {
  describeApplyMode,
  draftIdFor,
  findLatestOptEntry,
  hasMetaChanges,
  isMetaRewriteRecommendation,
  publishedId,
  recentOptimization,
  upsertOptLogEntry,
  type IntentAnalysis,
  type MetaOptimizationEntry,
} from '../meta-shared.js';

describe('meta-shared helpers', () => {
  it('recognizes rewrite recommendations including legacy rewrite-excerpt', () => {
    expect(isMetaRewriteRecommendation('rewrite-meta')).toBe(true);
    expect(isMetaRewriteRecommendation('rewrite-excerpt')).toBe(true);
    expect(isMetaRewriteRecommendation('rewrite-article')).toBe(false);
    expect(isMetaRewriteRecommendation('no-action')).toBe(false);
  });

  it('hasMetaChanges requires rewrite rec + title or excerpt', () => {
    const base: IntentAnalysis = {
      classification: 'partial-match',
      searcherWants: 'x',
      articleDelivers: 'y',
      recommendation: 'rewrite-meta',
      newTitle: null,
      newExcerpt: null,
      suggestedKeywords: null,
      reasoning: 'z',
    };
    expect(hasMetaChanges(base)).toBe(false);
    expect(hasMetaChanges({ ...base, newExcerpt: 'A solid hook about espresso in 2026.' })).toBe(
      true,
    );
    expect(hasMetaChanges({ ...base, newTitle: 'Best Cuppa Alternatives 2026' })).toBe(true);
    expect(
      hasMetaChanges({
        ...base,
        recommendation: 'rewrite-article',
        newExcerpt: 'something',
      }),
    ).toBe(false);
  });

  it('recentOptimization respects cooldown and force', () => {
    const log: MetaOptimizationEntry[] = [
      {
        slug: 'a',
        title: 'A',
        oldExcerpt: 'old',
        newExcerpt: 'new',
        date: '2026-07-20',
        classification: 'partial-match',
        recommendation: 'rewrite-meta',
        reasoning: 'x',
        gscAtOptimization: { impressions: 1, clicks: 0, ctr: 0, position: 5 },
      },
    ];
    const now = new Date('2026-08-03T12:00:00Z');
    expect(recentOptimization(log, 'a', { cooldownDays: 45, now })).toBeTruthy();
    expect(recentOptimization(log, 'a', { cooldownDays: 45, force: true, now })).toBeNull();
    expect(recentOptimization(log, 'a', { cooldownDays: 7, now })).toBeNull(); // 14d ago > 7
    expect(recentOptimization(log, 'missing', { cooldownDays: 45, now })).toBeNull();
  });

  it('upsertOptLogEntry keeps one entry per slug', () => {
    const a: MetaOptimizationEntry = {
      slug: 'x',
      title: 'X',
      oldExcerpt: '1',
      newExcerpt: '2',
      date: '2026-01-01',
      classification: 'partial-match',
      recommendation: 'rewrite-meta',
      reasoning: 'r',
      gscAtOptimization: { impressions: 1, clicks: 0, ctr: 0, position: 1 },
    };
    const b = { ...a, date: '2026-02-01', newExcerpt: '3' };
    const log = upsertOptLogEntry(upsertOptLogEntry([], a), b);
    expect(log).toHaveLength(1);
    expect(log[0].newExcerpt).toBe('3');
  });

  it('findLatestOptEntry picks newest date', () => {
    const log: MetaOptimizationEntry[] = [
      {
        slug: 'x',
        title: 'X',
        oldExcerpt: '1',
        newExcerpt: '2',
        date: '2026-01-01',
        classification: 'a',
        recommendation: 'r',
        reasoning: 'r',
        gscAtOptimization: { impressions: 1, clicks: 0, ctr: 0, position: 1 },
      },
      {
        slug: 'x',
        title: 'X',
        oldExcerpt: '1',
        newExcerpt: '3',
        date: '2026-03-01',
        classification: 'a',
        recommendation: 'r',
        reasoning: 'r',
        gscAtOptimization: { impressions: 1, clicks: 0, ctr: 0, position: 1 },
      },
    ];
    expect(findLatestOptEntry(log, 'x')?.newExcerpt).toBe('3');
  });

  it('id helpers and mode labels', () => {
    expect(publishedId('drafts.abc')).toBe('abc');
    expect(draftIdFor('abc')).toBe('drafts.abc');
    expect(draftIdFor('drafts.abc')).toBe('drafts.abc');
    expect(describeApplyMode('draft')).toMatch(/DRAFT/i);
    expect(describeApplyMode('live')).toMatch(/LIVE/i);
    expect(describeApplyMode('dry-run')).toMatch(/DRY RUN/i);
  });
});
