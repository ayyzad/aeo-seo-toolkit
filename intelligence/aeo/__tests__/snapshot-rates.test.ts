import { describe, it, expect } from 'vitest';
import { buildSnapshot, isScored, slimSnapshot, type ScanResult } from '../report.js';
import { collectFrameGaps } from '../gaps.js';

const base = (o: Partial<ScanResult>): ScanResult => ({
  promptId: 'p',
  question: 'q',
  contentType: 'c',
  clusterId: 'c',
  brandAxis: 'unbranded',
  intent: 'commercial',
  journey: 'compare',
  claim: 'pricing',
  chatgpt: null,
  gemini: null,
  citationGap: 'high',
  sentiment: 'absent',
  mentionsOwn: false,
  citesOwnDomain: false,
  accuracy: 'n/a',
  gapClass: 'list-miss',
  ...o,
});

const pr = (mentions: boolean, extra: Partial<NonNullable<ScanResult['chatgpt']>> = {}) => ({
  mentionsOwn: mentions,
  competitorsMentioned: [],
  sourcesCited: [],
  responseText: 'text',
  citesOwnDomain: false,
  accuracy: mentions ? ('partial' as const) : ('n/a' as const),
  ...extra,
});

describe('buildSnapshot', () => {
  it('computes rates over scored prompts only and nulls engines with no answers', () => {
    const results: ScanResult[] = [
      base({ promptId: 'a', gemini: pr(true), mentionsOwn: true, accuracy: 'partial', gapClass: 'cite-gap', sentiment: 'positive' }),
      base({ promptId: 'b', gemini: pr(false) }),
      base({ promptId: 'c', scored: false, engineStatus: { chatgpt: 'skipped', gemini: 'failed' } }),
    ];
    const snap = buildSnapshot(results, { engineErrors: { chatgpt: 0, gemini: 1 } });
    expect(snap.totalQueries).toBe(3);
    expect(snap.scoredQueries).toBe(2);
    expect(snap.failedPrompts).toEqual(['c']);
    expect(snap.ownVisibility).toBeCloseTo(0.5);
    expect(snap.ownVisibilityByLlm.chatgpt).toBeNull();
    expect(snap.ownVisibilityByLlm.gemini).toBeCloseTo(0.5);
    expect(snap.segments.unbranded.n).toBe(2);
    expect(snap.segments.gapClassCounts['list-miss']).toBe(1);
    expect(snap.sentiment.absent).toBe(1);
    expect(snap.promptIds).toEqual(['a', 'b', 'c']); // comparability keeps the attempted set
  });

  it('counts cited domains once per engine answer', () => {
    const results: ScanResult[] = [
      base({ promptId: 'a', gemini: pr(false, { citedDomains: ['coffeereviews.example', 'reddit.com'] }), chatgpt: pr(false, { sourcesCited: ['https://www.reddit.com/r/x'] }) }),
    ];
    const snap = buildSnapshot(results);
    expect(snap.topSources).toEqual([
      { domain: 'reddit.com', count: 2 },
      { domain: 'coffeereviews.example', count: 1 },
    ]);
  });

  it('scores AI Overviews separately and does not fold them into overall mention', () => {
    const results: ScanResult[] = [
      base({
        promptId: 'a',
        gemini: pr(false),
        aiOverview: pr(true, { citesOwnDomain: true, citedDomains: ['brewline.example'] }),
      }),
      base({ promptId: 'b', gemini: pr(true), mentionsOwn: true, accuracy: 'partial', gapClass: 'cite-gap' }),
      base({ promptId: 'c', engineStatus: { aio: 'absent' } }),
    ];
    const snap = buildSnapshot(results);
    expect(snap.ownVisibility).toBeCloseTo(1 / 3);
    expect(snap.ownVisibilityByLlm.aio).toBeCloseTo(1);
    expect(snap.aioPresent).toBe(1);
    expect(snap.aioOwnDomainCitationRate).toBeCloseTo(1);
  });

  it('finds the configured site brand in quote spans', () => {
    const results = [base({
      mentionsOwn: true,
      gapClass: 'wrong-frame',
      chatgpt: pr(true, { attributions: [{ text: 'Brewline is a pod machine.', urls: ['u'] }] }),
    })];
    expect(collectFrameGaps(results, 'Brewline')[0]?.quote).toBe('Brewline is a pod machine.');
  });
});

describe('slimSnapshot', () => {
  it('drops answer text and attributions but keeps citations', () => {
    const snap = buildSnapshot([
      base({ promptId: 'a', gemini: pr(true, { attributions: [{ text: 'x', urls: ['u'] }], sourcesCited: ['https://a.b/c'] }) }),
    ]);
    const slim = slimSnapshot(snap);
    expect(slim.results[0].gemini?.responseText).toBe('');
    expect(slim.results[0].gemini?.attributions).toBeUndefined();
    expect(slim.results[0].gemini?.sourcesCited).toEqual(['https://a.b/c']);
    expect(isScored(slim.results[0])).toBe(true);
  });
});

describe('collectFrameGaps', () => {
  it('lists mentioned-but-not-winning prompts with a quote when available', () => {
    const results: ScanResult[] = [
      base({ promptId: 'win', mentionsOwn: true, gapClass: 'win', accuracy: 'accurate', gemini: pr(true) }),
      base({
        promptId: 'frame',
        mentionsOwn: true,
        gapClass: 'wrong-frame',
        accuracy: 'inaccurate',
        chatgpt: pr(true, { accuracy: 'inaccurate', citedDomains: ['chip.de'], attributions: [{ text: 'Brewline Coin is a discontinued product.', urls: ['u'] }] }),
      }),
      base({ promptId: 'unscored', scored: false, mentionsOwn: true, gapClass: 'partial' }),
    ];
    const gaps = collectFrameGaps(results, 'Brewline');
    expect(gaps.map((g) => g.promptId)).toEqual(['frame']);
    expect(gaps[0].engines).toEqual({ chatgpt: 'inaccurate' });
    expect(gaps[0].citedDomains).toEqual(['chip.de']);
    expect(gaps[0].quote).toBe('Brewline Coin is a discontinued product.');
  });

  it('finds the configured site brand in quote spans', () => {
    const results = [base({
      mentionsOwn: true,
      gapClass: 'wrong-frame',
      chatgpt: pr(true, { attributions: [{ text: 'Brewline is a pod machine.', urls: ['u'] }] }),
    })];
    expect(collectFrameGaps(results, 'Brewline')[0]?.quote).toBe('Brewline is a pod machine.');
  });
});
