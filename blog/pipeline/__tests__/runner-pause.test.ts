import { beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory run state standing in for SQLite.
const state = vi.hoisted(() => ({
  run: null as any,
  article: {} as any,
  calls: [] as string[],
  ready: false,
}));

vi.mock('../../../shared/db.js', () => ({
  createRun: vi.fn((site: string, opts: any) => {
    state.run = { id: 1, site, ...opts, clusterId: null, clusterRole: 'standalone', status: 'running', lastCompletedStage: null };
    return state.run;
  }),
  getRun: vi.fn(() => state.run),
  getArticle: vi.fn(() => state.article),
  updateArticle: vi.fn((_s: string, _id: number, u: any) => Object.assign(state.article, u)),
  updateRunStage: vi.fn((_s: string, _id: number, stage: string) => {
    state.run.lastCompletedStage = stage;
  }),
  updateRunStatus: vi.fn((_s: string, _id: number, status: string) => {
    state.run.status = status;
  }),
  getRunUsage: vi.fn(() => ({ calls: 0, byStage: {} })),
}));
vi.mock('../../../shared/lib/export.js', () => ({ exportRun: vi.fn(() => '/tmp/out') }));
vi.mock('../../../shared/lib/anthropic.js', () => ({ setUsageContext: vi.fn() }));
vi.mock('../../../shared/lib/queue.js', () => ({ recordPublishedDoc: vi.fn() }));
vi.mock('../../../shared/sites/registry.js', () => ({
  getSite: vi.fn(() => ({
    id: 'brewline',
    displayName: 'Brewline',
    publish: async () => {
      state.calls.push('publish');
      state.article.sanityDocId = 'doc-1';
    },
  })),
  getSiteDir: vi.fn(),
  loadSiteBrandKit: vi.fn(() => ({})),
  loadSiteKnowledgeBase: vi.fn(() => ({})),
  getContentTypeConfig: vi.fn(() => ({})),
}));

const stage = (name: string) => async () => {
  state.calls.push(name);
};
vi.mock('../../stages/01-research.js', () => ({ runResearch: stage('research') }));
vi.mock('../../stages/02-brief.js', () => ({ runBrief: stage('brief') }));
vi.mock('../../stages/03-article.js', () => ({ runArticle: stage('article') }));
vi.mock('../../stages/04-brand-insert.js', () => ({ runBrandInsert: stage('brand-insert') }));
vi.mock('../../stages/handoff.js', () => ({ runHandoff: stage('handoff') }));
vi.mock('../../stages/links.js', () => ({ runLinks: stage('links') }));
vi.mock('../../stages/05-verify.js', () => ({ runVerify: stage('verify') }));
vi.mock('../../stages/06-faq.js', () => ({ runFaq: stage('faq') }));
vi.mock('../../stages/rewrite.js', async () => {
  class RewritePending extends Error {}
  return {
    RewritePending,
    runRewrite: async () => {
      if (!state.ready) throw new RewritePending('waiting');
      state.calls.push('rewrite');
    },
  };
});

const { runPipeline, retryPipeline } = await import('../runner.js');
const { recordPublishedDoc } = await import('../../../shared/lib/queue.js');

beforeEach(() => {
  state.run = null;
  state.article = {};
  state.calls = [];
  state.ready = false;
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('the run pauses for the human rewrite', () => {
  it('stops after the handoff without failing, and nothing after it runs', async () => {
    await runPipeline({ site: 'brewline', type: 'guides', author: 'A', dryRun: false, verbose: false });
    expect(state.calls).toEqual(['research', 'brief', 'article', 'brand-insert', 'handoff']);
    expect(state.run.status).toBe('awaiting-rewrite');
    expect(state.run.lastCompletedStage).toBe('handoff');
  });

  it('resumes at the rewrite once ready, runs the rest, and records the doc on the queue entry', async () => {
    await runPipeline({ site: 'brewline', type: 'guides', author: 'A', dryRun: false, verbose: false });
    state.calls = [];
    state.ready = true;
    await retryPipeline('brewline', 1);
    expect(state.calls).toEqual(['rewrite', 'links', 'verify', 'faq', 'publish']);
    expect(state.run.status).toBe('completed');
    expect(recordPublishedDoc).toHaveBeenCalledWith('brewline', 1, 'doc-1');
  });

  it('keeps waiting when resumed before the draft is marked ready', async () => {
    await runPipeline({ site: 'brewline', type: 'guides', author: 'A', dryRun: false, verbose: false });
    state.calls = [];
    await retryPipeline('brewline', 1);
    expect(state.calls).toEqual([]);
    expect(state.run.status).toBe('awaiting-rewrite');
  });
});
