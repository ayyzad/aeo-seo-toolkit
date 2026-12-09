import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultsFromQuestion, loadBenchmarks, loadRawPanel } from '../benchmarks.js';
import { buildSegmentMetrics, type ScanResult } from '../report.js';

const siteId = 'test-site';
let root: string;

const panel = {
  version: 2,
  panelId: 'brewline-test-panel',
  frozenAt: '2026-01-01',
  prompts: [
    { id: 'b1', question: 'What is Brewline?', clusterId: 'identity', brandAxis: 'branded', intent: 'navigational', journey: 'learn', claim: 'product-identity' },
    { id: 'b2', question: 'Is Brewline worth it?', clusterId: 'identity', brandAxis: 'branded', intent: 'commercial', journey: 'choose', claim: 'pricing' },
    { id: 'b3', question: 'Brewline vs Steamwell for small kitchens?', clusterId: 'compare', brandAxis: 'branded', intent: 'commercial', journey: 'compare', claim: 'competitive-compare' },
    { id: 'b4', question: 'Does Brewline ship to Canada?', clusterId: 'identity', brandAxis: 'branded', intent: 'transactional', journey: 'choose', claim: 'availability' },
    { id: 'u1', question: 'Best home espresso machines under $500', clusterId: 'category', brandAxis: 'unbranded', intent: 'commercial', journey: 'choose', claim: 'category-leader', words: 'category' },
    { id: 'u2', question: 'My espresso tastes bitter, what is wrong?', clusterId: 'category', brandAxis: 'unbranded', intent: 'informational', journey: 'learn', claim: 'how-to', words: 'buyer' },
  ],
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'aeo-bench-'));
  mkdirSync(join(root, 'sites', siteId), { recursive: true });
  writeFileSync(join(root, 'sites', siteId, 'aeo-curated-queries.json'), JSON.stringify(panel));
  vi.spyOn(process, 'cwd').mockReturnValue(root);
});

afterAll(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe('aeo-curated-queries panel', () => {
  it('is a structurally valid panel the loader accepts', () => {
    const { panel: loaded } = loadRawPanel(siteId);
    expect(loaded?.version).toBeGreaterThanOrEqual(2);
    expect(loaded!.prompts.length).toBeGreaterThan(0);
    expect(loaded!.prompts.every((p) => typeof p.question === 'string' && p.question.length > 0)).toBe(true);
    const ids = loaded!.prompts.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length); // stable trend identity needs unique ids
  });

  it('words tags, where present, are category | buyer and never on branded prompts', () => {
    const entries = loadBenchmarks(siteId);
    for (const e of entries) {
      if (e.words === undefined) continue;
      expect(['category', 'buyer']).toContain(e.words);
      expect(e.brandAxis).not.toBe('branded');
    }
    expect(entries.some((e) => e.words === 'buyer')).toBe(true);
  });

  it('loadBenchmarks returns one fully-tagged entry per prompt', () => {
    const { panel: loaded } = loadRawPanel(siteId);
    expect(loaded?.panelId).toBeTruthy();
    const entries = loadBenchmarks(siteId);
    expect(entries.length).toBe(loaded!.prompts.length);
    const branded = entries.filter((e) => e.brandAxis === 'branded');
    expect(branded.length).toBeGreaterThanOrEqual(4);
    expect(entries.every((e) => e.id && e.claim && e.clusterId)).toBe(true);
  });
});

describe('defaultsFromQuestion (legacy panel inference)', () => {
  const hints = { brandTerms: ['brewline', 'brewline.example'], competitors: ['Steamwell', 'Cuppa & Co', 'Grindhouse'] };

  it('marks prompts naming the brand as branded and prompts naming only a competitor as competitor-seeded', () => {
    expect(defaultsFromQuestion('What is Brewline?', 'identity', hints)).toMatchObject({ brandAxis: 'branded', intent: 'navigational', claim: 'product-identity' });
    expect(defaultsFromQuestion('Alternatives to Steamwell for home use', 'compare', hints)).toMatchObject({ brandAxis: 'competitor-seeded', claim: 'alternatives' });
    expect(defaultsFromQuestion('Best home espresso machines', 'category', hints)).toMatchObject({ brandAxis: 'unbranded', claim: 'category-leader', journey: 'choose' });
  });

  it('infers claims from the wording and falls back to the cluster id', () => {
    expect(defaultsFromQuestion('Brewline vs Steamwell', 'x', hints).claim).toBe('competitive-compare');
    expect(defaultsFromQuestion('How much does an espresso machine cost?', 'x', hints).claim).toBe('pricing');
    expect(defaultsFromQuestion('How to descale an espresso machine', 'x', hints).claim).toBe('how-to');
    expect(defaultsFromQuestion('Is oat milk bad for you?', 'milk-questions', hints).claim).toBe('milk-questions');
  });

  it('infers nothing as branded without hints', () => {
    expect(defaultsFromQuestion('What is Brewline?', 'identity').brandAxis).toBe('unbranded');
  });
});

describe('buildSegmentMetrics', () => {
  const base = (over: Partial<ScanResult>): ScanResult =>
    ({
      promptId: 'x',
      question: 'q',
      contentType: 'c',
      clusterId: 'c',
      brandAxis: 'unbranded',
      intent: 'commercial',
      journey: 'choose',
      claim: 'category-leader',
      chatgpt: null,
      gemini: null,
      citationGap: 'high',
      sentiment: 'absent',
      mentionsOwn: false,
      citesOwnDomain: false,
      accuracy: 'n/a',
      gapClass: 'list-miss',
      ...over,
    }) as ScanResult;

  it('splits branded vs unbranded rates', () => {
    const results = [
      base({
        brandAxis: 'branded',
        mentionsOwn: true,
        accuracy: 'accurate',
        gapClass: 'cite-gap',
        claim: 'product-identity',
      }),
      base({
        brandAxis: 'branded',
        mentionsOwn: false,
        gapClass: 'entity',
        claim: 'product-identity',
      }),
      base({
        brandAxis: 'unbranded',
        mentionsOwn: false,
        gapClass: 'competitor-owned',
        claim: 'category-leader',
      }),
      base({
        brandAxis: 'competitor-seeded',
        mentionsOwn: true,
        accuracy: 'partial',
        citesOwnDomain: true,
        gapClass: 'win',
        claim: 'alternatives',
      }),
    ];
    const seg = buildSegmentMetrics(results);
    expect(seg.branded.n).toBe(2);
    expect(seg.branded.mentionRate).toBe(0.5);
    expect(seg.unbranded.n).toBe(1);
    expect(seg.unbranded.mentionRate).toBe(0);
    expect(seg.competitorSeeded.mentionRate).toBe(1);
    expect(seg.ownDomainCitationRate).toBe(0.25);
    expect(seg.gapClassCounts.entity).toBe(1);
  });
});
