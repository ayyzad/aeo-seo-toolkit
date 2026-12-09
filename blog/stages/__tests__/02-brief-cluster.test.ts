import { describe, it, expect, vi, beforeEach } from 'vitest';

// Capture prompts passed to askClaudeJson
let capturedSystem = '';
let capturedUser = '';

vi.mock('../../../shared/lib/queue.js', () => ({
  listQueue: vi.fn((siteId: string, queueId: string) => {
    if (queueId === 'test-cluster') {
      return [
        {
          keywords: 'espresso machine vs grinder',
          questions: 'How does an espresso machine differ from a grinder?',
          contentType: 'explainers',
          clusterRole: 'spoke' as const,
        },
        {
          keywords: 'grinder burr types',
          questions: 'What is a burr grinder?',
          contentType: 'machine-basics',
          clusterRole: 'spoke' as const,
        },
      ];
    }
    return [];
  }),
}));

vi.mock('../../../shared/lib/cluster-registry.js', () => ({
  getCluster: vi.fn((siteId: string, clusterId: string) => {
    if (clusterId === 'test-cluster') {
      return {
        id: 'test-cluster',
        title: 'Espresso Machines Guide',
        targetKeyword: 'espresso machines',
        description: 'A cluster about espresso machines',
        hubSlug: 'ultimate-espresso-guide',
        spokes: [
          { slug: 'spoke-one', anchorText: 'First Spoke' },
          { slug: 'spoke-two', anchorText: 'Second Spoke' },
        ],
        status: 'in-progress',
      };
    }
    return null;
  }),
}));

vi.mock('../../../shared/db.js', () => ({
  getArticle: vi.fn(() => ({
    researchData: {
      query: 'test',
      serp: {
        organic: [
          { title: 'Top result', snippet: 'snippet', position: 1 },
        ],
        peopleAlsoAsk: [],
        relatedSearches: [],
      },
      scrapedPages: [],
    },
    brief: null,
    braindump: null,
    braindumpAngle: null,
  })),
  updateArticle: vi.fn(),
}));

vi.mock('../../../shared/lib/anthropic.js', () => ({
  askClaudeJson: vi.fn(async (system: string, user: string) => {
    capturedSystem = system;
    capturedUser = user;
    return {
      title: 'Test Article',
      targetKeyword: 'test',
      lsiKeywords: [],
      excerpt: 'Test excerpt',
      headingOutline: ['H2: Section'],
      uniqueAngle: 'unique',
      competitorGaps: [],
      citableFacts: [],
      serpIntent: 'test intent',
      serpCategory: 'test',
      clusterId: null,
      clusterRole: null,
      siblingContext: [],
    };
  }),
}));

vi.mock('../../../shared/lib/context.js', () => ({
  formatBrandKitSection: vi.fn(() => ''),
  formatKnowledgeSection: vi.fn(() => ''),
}));

vi.mock('../../../shared/sites/registry.js', () => ({
  getContentTypeConfig: vi.fn(() => ({
    wordCount: { min: 800, max: 1500 },
    briefInstructions: '',
  })),
}));

import { runBrief } from '../02-brief.js';
import type { StageContext, PipelineRun } from '../../../shared/pipeline/types.js';

function makeCtx(overrides: Partial<PipelineRun> = {}): StageContext {
  const run: PipelineRun = {
    id: 1,
    site: 'test-site',
    type: 'explainers',
    keywords: 'test keyword',
    questions: null,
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
    ...overrides,
  };

  return {
    run,
    article: {} as any,
    options: {
      site: 'test-site',
      type: 'explainers',
      dryRun: false,
      verbose: false,
      author: 'Test',
    },
    site: { domain: 'test.com', contentTypes: [] } as any,
    brandKit: {},
    knowledgeBase: {},
  };
}

describe('02-brief — cluster context', () => {
  beforeEach(() => {
    capturedSystem = '';
    capturedUser = '';
    vi.clearAllMocks();
  });

  it('includes sibling context in user prompt for spoke articles', async () => {
    await runBrief(makeCtx({ clusterId: 'test-cluster', clusterRole: 'spoke' }));

    expect(capturedUser).toContain('SPOKE');
    expect(capturedUser).toContain('spoke-one');
    expect(capturedUser).toContain('spoke-two');
    expect(capturedUser).toContain('Espresso Machines Guide');
  });

  it('uses hub instructions when clusterRole is hub', async () => {
    await runBrief(makeCtx({ clusterId: 'test-cluster', clusterRole: 'hub' }));

    expect(capturedUser).toContain('HUB');
    expect(capturedUser).toContain('Espresso Machines Guide');
    expect(capturedUser).toContain('pillar page');
  });

  it('skips cluster context for standalone articles', async () => {
    await runBrief(makeCtx({ clusterId: null, clusterRole: 'standalone' }));

    expect(capturedUser).not.toContain('Cluster Context');
    expect(capturedUser).not.toContain('HUB');
    expect(capturedUser).not.toContain('SPOKE');
  });

  it('handles missing cluster gracefully (clusterId set but not in registry)', async () => {
    // 'nonexistent' will return null from the mock
    await runBrief(makeCtx({ clusterId: 'nonexistent', clusterRole: 'spoke' }));

    expect(capturedUser).not.toContain('Cluster Context');
  });

  it('includes planned spoke topics from queue when writing a hub', async () => {
    await runBrief(makeCtx({ clusterId: 'test-cluster', clusterRole: 'hub' }));

    expect(capturedUser).toContain('Planned spoke topics');
    expect(capturedUser).toContain('espresso machine vs grinder');
    expect(capturedUser).toContain('grinder burr types');
  });

  it('does not list published spokes in the planned section', async () => {
    await runBrief(makeCtx({ clusterId: 'test-cluster', clusterRole: 'hub' }));

    // The queue mock returns 2 entries. The cluster mock has 2 published spokes.
    // "Planned spoke topics" should only show queue entries, not published spokes.
    // Count occurrences of "spoke-one" — it should only appear in the published section
    const plannedSection = capturedUser.split('Planned spoke topics')[1] || '';
    expect(plannedSection).not.toContain('spoke-one');
    expect(plannedSection).not.toContain('spoke-two');
  });
});
