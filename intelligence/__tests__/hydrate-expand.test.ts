import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GapTheme } from '../aeo/gaps.js';
import type { ArticleTarget } from '../hydrate/types.js';

// Mock askClaudeJson
vi.mock('../../shared/lib/anthropic.js', () => ({
  askClaudeJson: vi.fn(),
}));

import { askClaudeJson } from '../../shared/lib/anthropic.js';
import { expandTheme } from '../hydrate/expand.js';

const mockTheme: GapTheme = {
  id: 'test-theme',
  label: 'Test Theme',
  clusterId: '_unclustered',
  queries: [
    'What are the best espresso machines?',
    'Which machines make café-quality espresso without a café budget?',
  ],
  dominantCompetitors: ['Grindhouse', 'Steamwell'],
  llmAngles: ['LLMs produce ranked listicles of well-known apps'],
  framingAnalysis: {
    preserved: ['Grindhouse as default recommendation'],
    dropped: ['Stacking multiple apps as a strategy'],
    added: ['LLMs add browser extension category'],
    distorted: ['LLMs flatten nuance between offer and autopilot apps'],
  },
  suggestedContentAngle: 'Position as the autopilot alternative since Dosh shut down',
  priority: 'high',
};

const contentTypeNames = ['alternatives', 'explainers', 'brew-guides', 'data-privacy', 'gear-reviews'];

describe('expandTheme', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('converts a single theme into article targets with aeoIntel', async () => {
    const mockResponse = [
      {
        keywords: 'espresso machines, pod-free brewing, built-in grinder',
        questions: 'What are the best espresso machines?',
        contentType: 'alternatives',
        focusQueries: [
          'What are the best espresso machines?',
          'Which machines make café-quality espresso without a café budget?',
        ],
        rationale: 'Single article covers both queries — same user intent.',
      },
    ];

    vi.mocked(askClaudeJson).mockResolvedValue(mockResponse);

    const targets = await expandTheme(mockTheme, contentTypeNames);

    expect(targets).toHaveLength(1);
    expect(targets[0].keywords).toBe('espresso machines, pod-free brewing, built-in grinder');
    expect(targets[0].contentType).toBe('alternatives');
    expect(targets[0].themeId).toBe('test-theme');
    expect(targets[0].aeoIntel.gapTheme).toBe('test-theme');
    expect(targets[0].aeoIntel.dominantCompetitors).toEqual(['Grindhouse', 'Steamwell']);
    expect(targets[0].aeoIntel.writingGuidance.suggestedAngle).toBe(
      'Position as the autopilot alternative since Dosh shut down',
    );
    expect(targets[0].aeoIntel.writingGuidance.framingToPreserve).toEqual([
      'Grindhouse as default recommendation',
    ]);
    expect(targets[0].aeoIntel.writingGuidance.framingToRecover).toEqual([
      'Stacking multiple apps as a strategy',
    ]);
  });

  it('caps at 3 targets even if Claude returns more', async () => {
    const mockResponse = [
      { keywords: 'a', questions: 'q1', contentType: 'alternatives', focusQueries: ['q1'], rationale: 'r' },
      { keywords: 'b', questions: 'q2', contentType: 'explainers', focusQueries: ['q2'], rationale: 'r' },
      { keywords: 'c', questions: 'q3', contentType: 'brew-guides', focusQueries: ['q3'], rationale: 'r' },
      { keywords: 'd', questions: 'q4', contentType: 'data-privacy', focusQueries: ['q4'], rationale: 'r' },
    ];

    vi.mocked(askClaudeJson).mockResolvedValue(mockResponse);

    const targets = await expandTheme(mockTheme, contentTypeNames);
    expect(targets).toHaveLength(3);
  });

  it('filters out targets with invalid content types', async () => {
    const mockResponse = [
      { keywords: 'a', questions: 'q1', contentType: 'alternatives', focusQueries: ['q1'], rationale: 'r' },
      { keywords: 'b', questions: 'q2', contentType: 'INVALID', focusQueries: ['q2'], rationale: 'r' },
    ];

    vi.mocked(askClaudeJson).mockResolvedValue(mockResponse);

    const targets = await expandTheme(mockTheme, contentTypeNames);
    expect(targets).toHaveLength(1);
    expect(targets[0].contentType).toBe('alternatives');
  });

  it('returns empty array if Claude fails', async () => {
    vi.mocked(askClaudeJson).mockRejectedValue(new Error('API error'));

    const targets = await expandTheme(mockTheme, contentTypeNames);
    expect(targets).toEqual([]);
  });
});
