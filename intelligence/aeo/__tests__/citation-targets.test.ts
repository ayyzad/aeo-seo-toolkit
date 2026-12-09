import { describe, it, expect } from 'vitest';
import { citationTargetsFromSnapshot } from '../citation-targets.js';
import type { ProviderResult, ScanResult } from '../report.js';

function provider(domains: string[], mentionsOwn: boolean): ProviderResult {
  return {
    mentionsOwn,
    competitorsMentioned: [],
    sourcesCited: [],
    citedDomains: domains,
    responseText: '',
    citesOwnDomain: false,
    accuracy: 'n/a',
  };
}

function result(partial: Partial<ScanResult> & Pick<ScanResult, 'promptId' | 'question' | 'mentionsOwn'>): ScanResult {
  return {
    contentType: 'c',
    clusterId: 'c',
    brandAxis: 'unbranded',
    intent: 'informational',
    journey: 'learn',
    claim: 'category-leader',
    chatgpt: null,
    gemini: null,
    citationGap: 'high',
    sentiment: 'absent',
    citesOwnDomain: false,
    accuracy: 'n/a',
    gapClass: 'cite-gap',
    scored: true,
    ...partial,
  };
}

describe('citationTargetsFromSnapshot', () => {
  it('ranks domains cited on misses and notes wins', () => {
    const targets = citationTargetsFromSnapshot({
      brandName: 'Brewline',
      results: [
        result({
          promptId: 'p1',
          question: 'best espresso machines',
          mentionsOwn: false,
          chatgpt: provider(['coffeereviews.example', 'steamwell.example'], false),
        }),
        result({
          promptId: 'p2',
          question: 'machines like cuppa',
          mentionsOwn: false,
          gemini: provider(['coffeereviews.example'], false),
          aiOverview: provider(['cuppa.example'], false),
        }),
        result({
          promptId: 'p3',
          question: 'brewline review',
          mentionsOwn: true,
          chatgpt: provider(['coffeereviews.example'], true),
        }),
        result({
          promptId: 'p4',
          question: 'what is brewline',
          mentionsOwn: false,
          chatgpt: provider(['brewline.example'], false),
        }),
      ],
    });
    expect(targets[0].domain).toBe('coffeereviews.example');
    expect(targets[0].missedPrompts).toBe(2);
    expect(targets[0].alsoOnWins).toBe(1);
    expect(targets.find((t) => t.domain === 'brewline.example')).toBeUndefined();
  });
});
