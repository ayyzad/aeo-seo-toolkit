import { describe, it, expect, vi, beforeEach } from 'vitest';
import { splitParagraphs } from '../04-brand-insert.js';

// ---------------------------------------------------------------------------
// splitParagraphs — pure function, no mocks needed
// ---------------------------------------------------------------------------

describe('splitParagraphs', () => {
  it('splits on double newlines', () => {
    const md = 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.';
    expect(splitParagraphs(md)).toEqual([
      'First paragraph.',
      'Second paragraph.',
      'Third paragraph.',
    ]);
  });

  it('handles triple+ newlines the same as double', () => {
    const md = 'One.\n\n\nTwo.\n\n\n\nThree.';
    expect(splitParagraphs(md)).toEqual(['One.', 'Two.', 'Three.']);
  });

  it('preserves headings as separate blocks', () => {
    const md = '## Introduction\n\nSome intro text.\n\n## Next Section\n\nMore text.';
    expect(splitParagraphs(md)).toEqual([
      '## Introduction',
      'Some intro text.',
      '## Next Section',
      'More text.',
    ]);
  });

  it('preserves bullet lists as single blocks', () => {
    const md = 'Intro.\n\n- Item 1\n- Item 2\n- Item 3\n\nConclusion.';
    expect(splitParagraphs(md)).toEqual([
      'Intro.',
      '- Item 1\n- Item 2\n- Item 3',
      'Conclusion.',
    ]);
  });

  it('filters out empty blocks', () => {
    const md = '\n\nContent.\n\n\n\n';
    expect(splitParagraphs(md)).toEqual(['Content.']);
  });

  it('returns empty array for empty string', () => {
    expect(splitParagraphs('')).toEqual([]);
  });

  it('handles single paragraph with no breaks', () => {
    expect(splitParagraphs('Just one paragraph.')).toEqual(['Just one paragraph.']);
  });
});

// ---------------------------------------------------------------------------
// deterministic splice logic
// ---------------------------------------------------------------------------

describe('deterministic splice', () => {
  it('inserts content at the correct index', () => {
    const paragraphs = ['Para 0', 'Para 1', 'Para 2', 'Para 3', 'Para 4'];
    const insertAfter = 2;
    const insertContent = 'Brand mention paragraph.';

    const result = [
      ...paragraphs.slice(0, insertAfter + 1),
      insertContent,
      ...paragraphs.slice(insertAfter + 1),
    ];

    expect(result).toEqual([
      'Para 0',
      'Para 1',
      'Para 2',
      'Brand mention paragraph.',
      'Para 3',
      'Para 4',
    ]);
  });

  it('clamping keeps insertion away from edges', () => {
    const paragraphs = ['P0', 'P1', 'P2', 'P3', 'P4', 'P5'];

    // Requested index 0 should clamp to 2
    const clampedLow = Math.max(2, Math.min(0, paragraphs.length - 2));
    expect(clampedLow).toBe(2);

    // Requested index 99 should clamp to length - 2
    const clampedHigh = Math.max(2, Math.min(99, paragraphs.length - 2));
    expect(clampedHigh).toBe(4);

    // Requested index 3 stays at 3
    const clampedMid = Math.max(2, Math.min(3, paragraphs.length - 2));
    expect(clampedMid).toBe(3);
  });

  it('rejoined markdown preserves double-newline separation', () => {
    const paragraphs = ['First.', 'Second.', 'Third.'];
    const joined = paragraphs.join('\n\n');
    expect(joined).toBe('First.\n\nSecond.\n\nThird.');
  });
});

// ---------------------------------------------------------------------------
// runBrandInsert — mocked Claude calls
// ---------------------------------------------------------------------------

// Mock the anthropic module before importing the stage
vi.mock('../../../shared/lib/anthropic.js', () => ({
  askClaudeJson: vi.fn(),
  askClaude: vi.fn(),
  HAIKU_MODEL: 'claude-haiku-4-5',
  SONNET_MODEL: 'claude-sonnet-4-6',
}));

// Mock the db module
vi.mock('../../../shared/db.js', () => ({
  getArticle: vi.fn(),
  updateArticle: vi.fn(),
}));

// Mock the context helper
vi.mock('../../../shared/lib/context.js', () => ({
  formatBrandKitSection: vi.fn(() => 'Brand: Test Brand\nAbout: A test brand.'),
}));

import { runBrandInsert } from '../04-brand-insert.js';
import { askClaudeJson, askClaude } from '../../../shared/lib/anthropic.js';
import { getArticle, updateArticle } from '../../../shared/db.js';
import type { StageContext, PipelineRun, ArticleData } from '../../../shared/pipeline/types.js';

function makeCtx(overrides?: { articleMarkdown?: string | null; brief?: any }): StageContext {
  const run: PipelineRun = {
    id: 1,
    site: 'test-site',
    type: 'explainers',
    keywords: 'test keywords',
    questions: null,
    products: null,
    brands: null,
    topics: null,
    clusterId: null,
    clusterRole: 'standalone',
    author: 'Test',
    status: 'running',
    lastCompletedStage: 'article',
    errorMessage: null,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };

  const article: ArticleData = {
    runId: 1,
    brief: overrides?.brief ?? {
      title: 'Test Article',
      targetKeyword: 'test keyword',
      lsiKeywords: [],
      excerpt: 'Test excerpt',
      headingOutline: [],
      uniqueAngle: '',
      competitorGaps: [],
      citableFacts: [],
      serpIntent: 'The searcher wants a comparison of espresso machines',
      serpCategory: 'mainstream espresso machines',
      clusterId: null,
      clusterRole: null,
      siblingContext: [],
    },
    articleMarkdown: overrides?.articleMarkdown ??
      'Intro paragraph.\n\n## Section One\n\nFirst body paragraph.\n\nSecond body paragraph.\n\n## Section Two\n\nThird body paragraph.\n\nFourth body paragraph.\n\nConclusion paragraph.',
    researchData: null,
    faq: null,
    sanityDocId: null,
    braindump: null,
    braindumpAngle: null,
    claimsToVerify: null,
  };

  vi.mocked(getArticle).mockReturnValue(article);

  return {
    run,
    article,
    options: {
      site: 'test-site',
      type: 'explainers',
      dryRun: false,
      verbose: false,
      author: 'Test',
    },
    site: { domain: 'test.com', displayName: 'Test Site' } as any,
    brandKit: {},
    knowledgeBase: {},
  };
}

describe('runBrandInsert', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('skips when article is too short', async () => {
    const ctx = makeCtx({ articleMarkdown: 'One.\n\nTwo.\n\nThree.' });
    await runBrandInsert(ctx);
    expect(updateArticle).not.toHaveBeenCalled();
  });

  it('skips when Claude says no natural insertion point', async () => {
    const ctx = makeCtx();
    vi.mocked(askClaudeJson).mockResolvedValue({
      skip: true,
      insertAfterParagraph: null,
      reason: 'No natural fit for this article topic',
    });

    await runBrandInsert(ctx);
    expect(askClaude).not.toHaveBeenCalled();
    expect(updateArticle).not.toHaveBeenCalled();
  });

  it('inserts brand content at the chosen position', async () => {
    const ctx = makeCtx();
    vi.mocked(askClaudeJson).mockResolvedValue({
      skip: false,
      insertAfterParagraph: 3,
      reason: 'After discussing limitations of traditional apps',
    });
    vi.mocked(askClaude).mockResolvedValue('Brand mention paragraph about Test Brand.');

    await runBrandInsert(ctx);

    expect(askClaude).toHaveBeenCalledOnce();
    expect(updateArticle).toHaveBeenCalledOnce();

    const updateCall = vi.mocked(updateArticle).mock.calls[0];
    const updatedMarkdown = updateCall[2].articleMarkdown as string;

    // The brand paragraph should be present
    expect(updatedMarkdown).toContain('Brand mention paragraph about Test Brand.');

    // Original content should be preserved
    expect(updatedMarkdown).toContain('Intro paragraph.');
    expect(updatedMarkdown).toContain('Conclusion paragraph.');
  });

  it('clamps insertion index away from edges', async () => {
    const ctx = makeCtx();
    // Claude picks index 0 (too early), should clamp to 2
    vi.mocked(askClaudeJson).mockResolvedValue({
      skip: false,
      insertAfterParagraph: 0,
      reason: 'Picked the intro',
    });
    vi.mocked(askClaude).mockResolvedValue('Inserted brand text.');

    await runBrandInsert(ctx);
    expect(updateArticle).toHaveBeenCalledOnce();

    const updatedMarkdown = vi.mocked(updateArticle).mock.calls[0][2].articleMarkdown as string;
    const paragraphs = updatedMarkdown.split(/\n{2,}/).filter(Boolean);

    // "Inserted brand text." should NOT be at index 0 or 1
    expect(paragraphs[0]).not.toBe('Inserted brand text.');
    expect(paragraphs[1]).not.toBe('Inserted brand text.');
    // Should be at index 3 (after clamped position 2)
    expect(paragraphs[3]).toBe('Inserted brand text.');
  });

  it('throws when no article markdown exists', async () => {
    const ctx = makeCtx({ articleMarkdown: null });
    // Override the getArticle mock to return null markdown
    vi.mocked(getArticle).mockReturnValue({
      runId: 1,
      brief: { title: 'Test', targetKeyword: '', lsiKeywords: [], excerpt: '', headingOutline: [], uniqueAngle: '', competitorGaps: [], citableFacts: [], serpIntent: '', serpCategory: '', clusterId: null, clusterRole: null, siblingContext: [] },
      articleMarkdown: null,
      researchData: null,
      faq: null,
      sanityDocId: null,
      braindump: null,
      braindumpAngle: null,
      claimsToVerify: null,
    });
    await expect(runBrandInsert(ctx)).rejects.toThrow('no article content found');
  });

  it('throws when no brief exists', async () => {
    const ctx = makeCtx({ brief: null, articleMarkdown: 'Some content.\n\nMore.\n\nEven more.\n\nEnd.' });
    // Need to re-mock getArticle to return null brief
    vi.mocked(getArticle).mockReturnValue({
      runId: 1,
      brief: null,
      articleMarkdown: 'Some.\n\nMore.\n\nEven more.\n\nEnd.',
      researchData: null,
      faq: null,
      sanityDocId: null,
      braindump: null,
      braindumpAngle: null,
      claimsToVerify: null,
    });
    await expect(runBrandInsert(ctx)).rejects.toThrow('no content brief found');
  });

  it('passes surrounding paragraphs as context to the generate prompt', async () => {
    const ctx = makeCtx();
    vi.mocked(askClaudeJson).mockResolvedValue({
      skip: false,
      insertAfterParagraph: 4,
      reason: 'Good spot',
    });
    vi.mocked(askClaude).mockResolvedValue('Brand text.');

    await runBrandInsert(ctx);

    // Check that the generate call received paragraph context
    const generateCall = vi.mocked(askClaude).mock.calls[0];
    const systemPrompt = generateCall[0];

    // Should contain "paragraph BEFORE" and "paragraph AFTER" context
    expect(systemPrompt).toContain('paragraph BEFORE');
    expect(systemPrompt).toContain('paragraph AFTER');
  });
});
