import { describe, it, expect } from 'vitest';
import {
  classifyQueryShape,
  buildQueryShapeReport,
  normalizeQuery,
} from '../query-shape.js';

describe('normalizeQuery', () => {
  it('lowercases and collapses whitespace', () => {
    expect(normalizeQuery('  Best  Apps  ')).toBe('best apps');
  });
});

describe('classifyQueryShape', () => {
  it('classifies short head terms as keyword', () => {
    expect(classifyQueryShape('steamwell alternative')).toBe('keyword');
    expect(classifyQueryShape('espresso machine reviews')).toBe('keyword');
    expect(classifyQueryShape('espresso')).toBe('keyword');
    expect(classifyQueryShape('staking apps')).toBe('keyword');
  });

  it('classifies interrogatives as question', () => {
    expect(classifyQueryShape('how does the steamwell machine work')).toBe('question');
    expect(classifyQueryShape('is steamwell reliable')).toBe('question');
    expect(classifyQueryShape('what are the best espresso machines')).toBe('question');
    expect(classifyQueryShape('which espresso machines last the longest')).toBe('question');
    expect(classifyQueryShape('can you make espresso without a machine')).toBe('question');
  });

  it('classifies explicit ? as question even without starter word', () => {
    expect(classifyQueryShape('steamwell machine safe?')).toBe('question');
  });

  it('classifies long non-question phrases as long-nl', () => {
    expect(
      classifyQueryShape(
        "i'm looking for non-pod espresso machines that are best in terms of crema",
      ),
    ).toBe('long-nl');
    expect(
      classifyQueryShape('best machines similar to steamwell for small kitchens 2026'),
    ).toBe('long-nl');
  });

  it('does not treat short "best X" as question', () => {
    expect(classifyQueryShape('best espresso machines')).toBe('keyword');
  });
});

describe('buildQueryShapeReport', () => {
  it('aggregates impressions and lists top queries per shape', () => {
    const report = buildQueryShapeReport(
      [
        { query: 'steamwell alternative', impressions: 100, clicks: 2, position: 8 },
        { query: 'how does steamwell work', impressions: 50, clicks: 5, position: 4 },
        { query: 'is steamwell reliable', impressions: 30, clicks: 1, position: 3 },
        {
          query: 'machines like steamwell for making espresso at home every week',
          impressions: 20,
          clicks: 0,
          position: 12,
        },
      ],
      5,
    );

    expect(report.total.queries).toBe(4);
    expect(report.total.impressions).toBe(200);
    expect(report.buckets.keyword.impressions).toBe(100);
    expect(report.buckets.question.impressions).toBe(80);
    expect(report.buckets['long-nl'].impressions).toBe(20);
    expect(report.buckets.question.queries).toBe(2);
    expect(report.buckets.question.top[0].query).toBe('how does steamwell work');
    // impression-weighted position for questions: (4*50 + 3*30) / 80 = 3.625
    expect(report.buckets.question.avgPosition).toBeCloseTo(3.625, 3);
  });
});
