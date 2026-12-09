import { describe, it, expect, vi, beforeEach } from 'vitest';

let capturedSystem = '';

vi.mock('../../../shared/db.js', () => ({
  getArticle: vi.fn(() => ({
    runId: 1,
    brief: {
      title: 'Best Espresso Machines Under $500',
      targetKeyword: 'espresso machines under 500',
      lsiKeywords: ['home espresso', 'budget'],
      excerpt: 'Compared 8 espresso machines under $500.',
      headingOutline: ['H2: Top Apps', 'H2: How to Choose'],
      keyTakeaways: ['**Best overall:** Steamwell'],
      uniqueAngle: 'Includes a compact alternative',
      competitorGaps: ['Missing compact options'],
      citableFacts: [],
      serpIntent: 'Searcher wants a comparison of mainstream espresso machines under $500',
      serpCategory: 'mainstream espresso machines',
    },
    articleMarkdown: null,
  })),
  updateArticle: vi.fn(),
}));

vi.mock('../../../shared/lib/anthropic.js', () => ({
  askClaude: vi.fn(async (system: string) => {
    capturedSystem = system;
    return '## Top Apps\n\nHere are the best espresso machines.\n\n## How to Choose\n\nConsider these factors.';
  }),
}));

vi.mock('../../../shared/lib/context.js', () => ({
  formatBrandKitSection: vi.fn((_data: any, ...sections: string[]) => {
    // Return different content based on which sections are requested
    return sections.map(s => `[${s} section content]`).join('\n');
  }),
}));

vi.mock('../../../shared/sites/registry.js', () => ({
  getContentTypeConfig: vi.fn(() => ({
    articleInstructions: '',
    wordCount: { min: 1000, max: 2000 },
  })),
  getSiteDir: vi.fn(() => '/tmp/fake-site'),
}));

vi.mock('../../../shared/lib/cluster-registry.js', () => ({
  loadLinkTargets: vi.fn(() => []),
  getCluster: vi.fn(() => null),
}));

import { runArticle } from '../03-article.js';
import { formatBrandKitSection } from '../../../shared/lib/context.js';
import type { StageContext, PipelineRun } from '../../../shared/pipeline/types.js';

function makeArticleCtx(): StageContext {
  const run: PipelineRun = {
    id: 1,
    site: 'example-site',
    type: 'alternatives',
    keywords: 'espresso machines under 500',
    questions: null,
    products: null,
    brands: null,
    topics: null,
    clusterId: null,
    clusterRole: 'standalone',
    author: 'Test',
    status: 'running',
    lastCompletedStage: 'brief',
    errorMessage: null,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };

  return {
    run,
    article: {} as any,
    options: {
      site: 'example-site',
      type: 'alternatives',
      dryRun: false,
      verbose: false,
      author: 'Test',
    },
    site: { domain: 'brewline.example', displayName: 'Brewline' } as any,
    brandKit: {},
    knowledgeBase: {},
  };
}

describe('03-article — brand-agnostic writing', () => {
  beforeEach(() => {
    capturedSystem = '';
    vi.clearAllMocks();
  });

  it('does NOT request brand foundations from brand kit', async () => {
    await runArticle(makeArticleCtx());

    // formatBrandKitSection should be called with contentTypes and writingRules, NOT foundations
    const calls = vi.mocked(formatBrandKitSection).mock.calls;
    expect(calls.length).toBeGreaterThan(0);

    const requestedSections = calls[0].slice(1); // skip the data arg
    expect(requestedSections).not.toContain('foundations');
    expect(requestedSections).toContain('contentTypes');
    expect(requestedSections).toContain('writingRules');
  });

  it('system prompt does not identify as writing for a specific domain', async () => {
    await runArticle(makeArticleCtx());

    // Should NOT say "You are an expert content writer for brewline.example"
    expect(capturedSystem).not.toContain('brewline.example');
    expect(capturedSystem).not.toContain('Brewline');
  });

  it('system prompt includes SERP intent context', async () => {
    await runArticle(makeArticleCtx());

    expect(capturedSystem).toContain('SERP Intent:');
    expect(capturedSystem).toContain('mainstream espresso machines');
  });

  it('system prompt instructs not to pitch any brand', async () => {
    await runArticle(makeArticleCtx());

    expect(capturedSystem).toContain('Do NOT pitch or promote any specific product or brand');
  });
});
