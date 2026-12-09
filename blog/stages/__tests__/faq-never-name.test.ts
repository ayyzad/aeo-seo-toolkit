import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleData, StageContext } from '../../../shared/pipeline/types.js';

let row: ArticleData;
vi.mock('../../../shared/db.js', () => ({
  getArticle: vi.fn(() => row),
  updateArticle: vi.fn((_site: string, _id: number, updates: Partial<ArticleData>) => {
    row = { ...row, ...updates };
  }),
}));
vi.mock('../../../shared/lib/queue.js', () => ({ listQueue: vi.fn(() => []) }));
vi.mock('../../../shared/lib/context.js', () => ({ formatBrandKitSection: vi.fn(() => '') }));
let modelReply: unknown;
vi.mock('../../../shared/lib/anthropic.js', () => ({ askClaudeJson: vi.fn(async () => modelReply) }));

const { runFaq } = await import('../06-faq.js');

const ctx = (neverName?: string[]) =>
  ({
    run: { id: 3, site: 'brewline', clusterId: null },
    site: { id: 'brewline', domain: 'example.com', neverName },
    brandKit: {},
  }) as unknown as StageContext;

beforeEach(() => {
  row = {
    runId: 3,
    articleMarkdown: '## Body\n\nText.',
    brief: { title: 'A title', targetKeyword: 'kw', clusterRole: 'standalone', siblingContext: [] },
  } as unknown as ArticleData;
  modelReply = [
    { question: 'What does it cost?', answer: 'About $400 for the starter machine.' },
    { question: 'Is it cheaper than Steamwell?', answer: 'Yes.' },
    { question: 'Who uses it?', answer: 'People who skip the big Grindhouse bundles.' },
  ];
});

describe('faq stage and the never-name list', () => {
  it('drops pairs that name a listed company', async () => {
    await runFaq(ctx(['Steamwell', 'Grindhouse']));
    expect(row.faq).toEqual([{ question: 'What does it cost?', answer: 'About $400 for the starter machine.' }]);
  });

  it('keeps every pair when the site has no list', async () => {
    await runFaq(ctx());
    expect(row.faq).toHaveLength(3);
  });

  it('fails when nothing is left', async () => {
    modelReply = [{ question: 'Better than Steamwell?', answer: 'Yes.' }];
    await expect(runFaq(ctx(['Steamwell']))).rejects.toThrow(/named a company/);
  });
});
