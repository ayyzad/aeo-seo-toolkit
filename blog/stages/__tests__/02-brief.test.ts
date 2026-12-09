import { describe, it, expect, vi, beforeEach } from 'vitest';

// Capture the prompts passed to askClaudeJson
let capturedSystem = '';
let capturedUser = '';

vi.mock('../../../shared/db.js', () => ({
  getArticle: vi.fn(() => ({
    runId: 1,
    researchData: {
      query: 'best espresso machines under 500',
      serp: {
        organic: [
          { title: 'Best Espresso Machines - Example Review', snippet: 'Steamwell, Cuppa & Co, Grindhouse...', position: 1 },
          { title: '5 machines that pull great shots - Example Daily', snippet: 'No fuss to set up...', position: 2 },
          { title: 'Best Espresso Machines 2026 - Example Guide', snippet: 'Steamwell warms up in 30 seconds...', position: 3 },
        ],
        peopleAlsoAsk: ['Do cheap espresso machines last?'],
        relatedSearches: ['espresso machines that actually last'],
      },
      scrapedPages: [
        { url: 'https://example.org/best-machines', title: 'Best Espresso Machines', markdown: 'Review of the top machines...' },
      ],
    },
    articleMarkdown: null,
    brief: null,
  })),
  updateArticle: vi.fn(),
}));

vi.mock('../../../shared/lib/anthropic.js', () => ({
  askClaudeJson: vi.fn(async (system: string, user: string) => {
    capturedSystem = system;
    capturedUser = user;
    return {
      serpIntent: 'Searcher wants a comparison of mainstream espresso machines',
      serpCategory: 'mainstream espresso machines',
      title: 'Best Espresso Machines Under $500',
      targetKeyword: 'espresso machines under 500',
      lsiKeywords: ['home espresso', 'budget espresso machine'],
      excerpt: 'We compared 8 espresso machines under $500. Steamwell and Cuppa & Co lead, but one newcomer has the smallest footprint.',
      headingOutline: ['H2: Top Machines Compared'],
      keyTakeaways: ['**Best overall:** Steamwell for beginners'],
      uniqueAngle: 'Includes a compact alternative',
      competitorGaps: ['No one covers compact machines'],
      citableFacts: [],
    };
  }),
}));

vi.mock('../../../shared/lib/context.js', () => ({
  formatBrandKitSection: vi.fn(() => 'Brand: Brewline'),
  formatKnowledgeSection: vi.fn(() => 'Knowledge: home espresso machines'),
}));

vi.mock('../../../shared/sites/registry.js', () => ({
  getContentTypeConfig: vi.fn(() => ({
    briefInstructions: '',
    articleInstructions: '',
    wordCount: { min: 1000, max: 2000 },
  })),
}));

import { runBrief } from '../02-brief.js';
import type { StageContext, PipelineRun } from '../../../shared/pipeline/types.js';

function makeBriefCtx(): StageContext {
  const run: PipelineRun = {
    id: 1,
    site: 'example-site',
    type: 'alternatives',
    keywords: 'espresso machines under 500',
    questions: 'Which espresso machines last longest?',
    products: null,
    brands: null,
    topics: null,
    clusterId: null,
    clusterRole: 'standalone',
    author: 'Test',
    status: 'running',
    lastCompletedStage: 'research',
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

describe('02-brief — intent classification', () => {
  beforeEach(() => {
    capturedSystem = '';
    capturedUser = '';
    vi.clearAllMocks();
  });

  it('system prompt includes SERP intent analysis instructions', async () => {
    await runBrief(makeBriefCtx());

    expect(capturedSystem).toContain('SERP Intent Analysis');
    expect(capturedSystem).toContain('what the searcher ACTUALLY wants');
  });

  it('system prompt tells Claude NOT to position around the brand', async () => {
    await runBrief(makeBriefCtx());

    expect(capturedSystem).toContain('do NOT position the article around');
  });

  it('JSON schema includes serpIntent and serpCategory fields', async () => {
    await runBrief(makeBriefCtx());

    expect(capturedSystem).toContain('"serpIntent"');
    expect(capturedSystem).toContain('"serpCategory"');
  });

  it('excerpt instructions specify no brand mentions', async () => {
    await runBrief(makeBriefCtx());

    expect(capturedSystem).toContain('Do NOT mention');
    expect(capturedSystem).toContain('sound like marketing copy');
  });

  it('excerpt instructions emphasize SERP differentiation', async () => {
    await runBrief(makeBriefCtx());

    expect(capturedSystem).toContain('Differentiate from the snippets');
    expect(capturedSystem).toContain('Lead with the answer or hook');
  });

  it('user prompt passes SERP data for analysis', async () => {
    await runBrief(makeBriefCtx());

    // The user prompt should contain SERP data from research
    expect(capturedUser).toContain('Example Review');
    expect(capturedUser).toContain('Example Daily');
  });
});
