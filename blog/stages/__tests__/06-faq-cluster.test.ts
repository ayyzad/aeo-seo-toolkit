import { describe, it, expect, vi, beforeEach } from 'vitest';

let capturedSystem = '';

vi.mock('../../../shared/db.js', () => ({
  getArticle: vi.fn(() => ({
    brief: {
      title: 'Test Hub Article',
      targetKeyword: 'espresso machines',
      clusterRole: 'hub',
      siblingContext: [],
    },
    articleMarkdown: 'Some article content about espresso machines and beans.',
  })),
  updateArticle: vi.fn(),
}));

vi.mock('../../../shared/lib/queue.js', () => ({
  listQueue: vi.fn(() => [
    {
      keywords: 'espresso machine vs grinder',
      questions: 'How does an espresso machine differ from a grinder?',
      contentType: 'explainers',
      clusterRole: 'spoke' as const,
    },
  ]),
}));

vi.mock('../../../shared/lib/anthropic.js', () => ({
  askClaudeJson: vi.fn(async (system: string) => {
    capturedSystem = system;
    return [{ question: 'Test?', answer: 'Answer.' }];
  }),
}));

vi.mock('../../../shared/lib/context.js', () => ({
  formatBrandKitSection: vi.fn(() => ''),
}));

import { runFaq } from '../06-faq.js';
import type { StageContext, PipelineRun } from '../../../shared/pipeline/types.js';

function makeCtx(overrides: Partial<PipelineRun> = {}): StageContext {
  return {
    run: {
      id: 1,
      site: 'test-site',
      type: 'hub-article',
      keywords: 'espresso machines',
      questions: null,
      products: null,
      brands: null,
      topics: null,
      clusterId: 'test-cluster',
      clusterRole: 'hub',
      author: 'Test',
      status: 'running',
      lastCompletedStage: 'verify',
      errorMessage: null,
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
      ...overrides,
    },
    article: {} as any,
    options: {
      site: 'test-site',
      type: 'hub-article',
      dryRun: false,
      verbose: false,
      author: 'Test',
    },
    site: { domain: 'test.com', contentTypes: [] } as any,
    brandKit: {},
    knowledgeBase: {},
  };
}

describe('06-faq — hub cluster-scoped FAQs', () => {
  beforeEach(() => {
    capturedSystem = '';
    vi.clearAllMocks();
  });

  it('generates cluster-scoped FAQ for hub even when siblingContext is empty but queue has spokes', async () => {
    await runFaq(makeCtx());

    expect(capturedSystem).toContain('HUB');
    expect(capturedSystem).toContain('cluster');
    expect(capturedSystem).toContain('espresso machine vs grinder');
  });
});
