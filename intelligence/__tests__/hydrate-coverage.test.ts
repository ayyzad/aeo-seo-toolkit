import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ArticleTarget } from '../hydrate/types.js';
import type { AeoIntel } from '../../shared/pipeline/types.js';

// Mock serper
vi.mock('../../shared/lib/serper.js', () => ({
  searchGoogle: vi.fn(),
}));

// Mock queue
vi.mock('../../shared/lib/queue.js', () => ({
  listQueue: vi.fn(() => []),
  listDone: vi.fn(() => []),
}));

// Mock the SERP cache — keep this a pure unit test, don't touch real SQLite
vi.mock('../../shared/db.js', () => ({
  getCachedSerp: vi.fn(() => null),
  setCachedSerp: vi.fn(),
}));

import { searchGoogle } from '../../shared/lib/serper.js';
import { checkCoverage } from '../hydrate/coverage.js';

const stubAeoIntel: AeoIntel = {
  gapTheme: 'test',
  dominantCompetitors: [],
  llmAngles: [],
  framingAnalysis: { preserved: [], dropped: [], added: [], distorted: [] },
  writingGuidance: {
    suggestedAngle: 'test angle',
    framingToPreserve: [],
    framingToRecover: [],
    competitorCounterpoints: [],
    llmOptimizationNotes: [],
  },
};

function makeTarget(questions: string, contentType = 'alternatives'): ArticleTarget {
  return {
    keywords: 'test keywords',
    questions,
    contentType,
    clusterRole: 'spoke',
    clusterId: '_standalone',
    focusQueries: [questions],
    themeId: 'test-theme',
    aeoIntel: stubAeoIntel,
  };
}

describe('checkCoverage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('drops targets when site already appears in SERP', async () => {
    vi.mocked(searchGoogle).mockResolvedValue({
      organic: [
        { title: 'Existing article', url: 'https://www.brewline.example/blog/existing', snippet: '', position: 5 },
      ],
      peopleAlsoAsk: [],
      relatedSearches: [],
    });

    const targets = [makeTarget('What are the best espresso machines?')];
    const result = await checkCoverage(targets, 'example-site', 'brewline.example');

    expect(result).toHaveLength(0);
  });

  it('keeps targets when site does not appear in SERP', async () => {
    vi.mocked(searchGoogle).mockResolvedValue({
      organic: [
        { title: 'Competitor article', url: 'https://steamwell.example/best-apps', snippet: '', position: 1 },
      ],
      peopleAlsoAsk: [],
      relatedSearches: [],
    });

    const targets = [makeTarget('What are the best espresso machines?')];
    const result = await checkCoverage(targets, 'example-site', 'brewline.example');

    expect(result).toHaveLength(1);
  });

  it('handles Serper failures gracefully (keeps target)', async () => {
    vi.mocked(searchGoogle).mockRejectedValue(new Error('API error'));

    const targets = [makeTarget('What are the best espresso machines?')];
    const result = await checkCoverage(targets, 'example-site', 'brewline.example');

    expect(result).toHaveLength(1);
  });

  it('drops targets that are too similar to existing queue items', async () => {
    const { listQueue } = await import('../../shared/lib/queue.js');
    vi.mocked(listQueue).mockReturnValue([
      { keywords: 'espresso machines home', questions: 'What are the best espresso machines for home use?', contentType: 'alternatives', clusterRole: 'spoke' },
    ]);

    // Serper returns no site overlap — so only dedup should catch this
    vi.mocked(searchGoogle).mockResolvedValue({
      organic: [
        { title: 'Competitor', url: 'https://steamwell.example/apps', snippet: '', position: 1 },
      ],
      peopleAlsoAsk: [],
      relatedSearches: [],
    });

    const targets = [makeTarget('What are the best espresso machines for home baristas?')];
    const result = await checkCoverage(targets, 'example-site', 'brewline.example');

    // Should be dropped by dedup (high similarity to existing queue item)
    expect(result).toHaveLength(0);
  });
});
