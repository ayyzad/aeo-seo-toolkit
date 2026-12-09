import { describe, it, expect } from 'vitest';
import type { ArticleTarget } from '../types.js';
import type { AeoIntel } from '../../../shared/pipeline/types.js';
import { clusterBySerpOverlap, hostOverlap, hostsFromUrls } from '../cluster-serp.js';

const stubAeo: AeoIntel = {
  gapTheme: 't',
  dominantCompetitors: [],
  llmAngles: [],
  framingAnalysis: { preserved: [], dropped: [], added: [], distorted: [] },
  writingGuidance: {
    suggestedAngle: 'a',
    framingToPreserve: [],
    framingToRecover: [],
    competitorCounterpoints: [],
    llmOptimizationNotes: [],
  },
};

function target(questions: string, hosts: string[], opportunity = 0.4): ArticleTarget {
  return {
    keywords: questions,
    questions,
    contentType: 'explainers',
    clusterRole: 'spoke',
    clusterId: 'espresso-apps-no-expiration',
    focusQueries: [questions],
    themeId: 't',
    aeoIntel: stubAeo,
    serpHosts: hosts,
    keywordScore: {
      metrics: [],
      opportunity,
      primary: {
        keyword: questions,
        searchVolume: 100,
        difficulty: 40,
        intent: 'informational',
        cpc: null,
      },
    },
  };
}

describe('hostsFromUrls', () => {
  it('strips www and dedupes', () => {
    expect(
      hostsFromUrls(['https://www.CoffeeReviews.example/a', 'https://coffeereviews.example/b', 'not a url']),
    ).toEqual(['coffeereviews.example']);
  });
});

describe('hostOverlap', () => {
  it('is Jaccard', () => {
    expect(hostOverlap(['a.com', 'b.com', 'c.com'], ['b.com', 'c.com', 'd.com'])).toBeCloseTo(0.5);
  });
  it('is 0 when either side is empty', () => {
    expect(hostOverlap([], ['a.com'])).toBe(0);
  });
});

describe('clusterBySerpOverlap', () => {
  it('merges targets that share most SERP hosts and keeps the higher opportunity', () => {
    const shared = ['steamwell.example', 'cuppa.example', 'grindhouse.example', 'coffeereviews.example', 'forbes.com'];
    const a = target('best espresso machines', shared, 0.4);
    const b = target('espresso machines that last', [...shared, 'baristapro.example'], 0.7);
    const { kept, clusters } = clusterBySerpOverlap([a, b], 0.5);
    expect(kept).toHaveLength(1);
    expect(kept[0].questions).toBe('espresso machines that last');
    expect(kept[0].mergedFrom).toEqual(['best espresso machines']);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].dropped).toHaveLength(1);
  });

  it('leaves distinct SERPs as separate articles', () => {
    const a = target('espresso machines', ['steamwell.example', 'cuppa.example']);
    const b = target('how to descale a kettle', ['kettlecare.example', 'homeguide.example']);
    const { kept } = clusterBySerpOverlap([a, b], 0.5);
    expect(kept).toHaveLength(2);
  });
});
