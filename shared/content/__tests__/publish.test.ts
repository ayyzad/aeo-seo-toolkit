import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ClusterDef } from '../../lib/cluster-registry.js';
import type { StageContext } from '../../pipeline/types.js';
import { publishArticle, type PublishDeps } from '../publish.js';
import { MarkdownContentStore } from '../markdown-store.js';

let dir: string;
let store: MarkdownContentStore;
let clusters: Record<string, ClusterDef>;
let recorded: string[];
let logs: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'publish-'));
  store = new MarkdownContentStore(dir, () => '2026-03-01T00:00:00.000Z');
  clusters = {
    'espresso-basics': {
      id: 'espresso-basics',
      title: 'Espresso basics',
      targetKeyword: 'espresso basics',
      description: '',
      hubSlug: null,
      spokes: [],
      status: 'planning',
    },
  };
  recorded = [];
  logs = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const deps = (): Partial<PublishDeps> => ({
  store,
  getCluster: (_s, id) => clusters[id] ?? null,
  addSpoke: (_s, id, spoke) => {
    if (!clusters[id].spokes.some((x) => x.slug === spoke.slug)) clusters[id].spokes.push(spoke);
  },
  updateCluster: (_s, id, updates) => {
    clusters[id] = { ...clusters[id], ...updates };
  },
  recordDocId: (_s, _r, id) => void recorded.push(id),
  now: () => '2026-03-01T00:00:00.000Z',
  log: (m) => void logs.push(m),
});

function ctx(over: { title?: string; clusterId?: string | null; clusterRole?: 'hub' | 'spoke' | 'standalone'; body?: string; type?: string } = {}): StageContext {
  return {
    run: { id: 7, site: 'example-site', type: over.type ?? 'guides', clusterId: over.clusterId ?? null, clusterRole: over.clusterRole ?? 'standalone' },
    article: {
      runId: 7,
      brief: {
        title: over.title ?? 'How to dial in espresso at home',
        targetKeyword: 'dial in espresso',
        lsiKeywords: ['espresso', 'grind size', 'shot time', 'tamping', 'puck', 'sixth'],
        excerpt: 'Nine bar and a 25 second shot is the target; here is how to get there.',
      },
      articleMarkdown: over.body ?? '## Start with the grind\n\nGo finer until the shot takes 25 seconds.\n',
      faq: [{ question: 'How fine?', answer: 'Like table salt.' }],
    },
    options: {} as any,
    site: { id: 'example-site', domain: 'brewline.example', output: { kind: 'markdown' } } as any,
    brandKit: {},
    knowledgeBase: {},
  } as unknown as StageContext;
}

describe('publishArticle', () => {
  it('saves the article as a draft with meta fields, tags, category and FAQ, and records the store id', async () => {
    await publishArticle(ctx(), deps());
    const p = (await store.getPost('how-to-dial-in-espresso-at-home'))!;
    expect(p).toMatchObject({
      status: 'draft',
      title: 'How to dial in espresso at home',
      excerpt: 'Nine bar and a 25 second shot is the target; here is how to get there.',
      category: 'guides',
      role: 'standalone',
      publishedAt: '2026-03-01T00:00:00.000Z',
      faq: [{ question: 'How fine?', answer: 'Like table salt.' }],
    });
    expect(p.tags).toEqual(['espresso', 'grind size', 'shot time', 'tamping', 'puck']);
    expect(await store.getPost('how-to-dial-in-espresso-at-home', { status: 'published' })).toBeNull();
    expect(recorded).toEqual([p.id]);
  });

  it('refuses a run with no brief or no body', async () => {
    const c = ctx();
    (c.article as any).brief = null;
    await expect(publishArticle(c, deps())).rejects.toThrow(/brief/);
    await expect(publishArticle(ctx({ body: '  ' }), deps())).rejects.toThrow(/body/);
  });

  it('fixes mangled internal links and strips links to posts that do not exist', async () => {
    await store.savePost({ slug: 'what-reviews-dont-tell-you', title: 'Reviews', body: 'x', status: 'published' });
    const body = 'See [reviews](/blog/what-reviews-don-t-tell-you) and [ghost](/blog/ghost-post) and [shop](/shop).\n';
    await publishArticle(ctx({ body }), deps());
    const p = (await store.getPost('how-to-dial-in-espresso-at-home'))!;
    expect(p.body).toBe('See [reviews](/blog/what-reviews-dont-tell-you) and ghost and [shop](/shop).\n');
  });

  it('gives a new slug when a published post already has it, but reuses its own draft on a retry', async () => {
    await store.savePost({ slug: 'how-to-dial-in-espresso-at-home', title: 'Old', body: 'x', status: 'published' });
    await publishArticle(ctx(), deps());
    expect(await store.listSlugs({ status: 'any' })).toEqual(['how-to-dial-in-espresso-at-home', 'how-to-dial-in-espresso-at-home-2']);
    await publishArticle(ctx(), deps());
    expect(await store.listPosts({ status: 'draft' })).toHaveLength(1);
  });

  it('registers a spoke under its cluster, once, and starts a planning cluster', async () => {
    await publishArticle(ctx({ clusterId: 'espresso-basics', clusterRole: 'spoke' }), deps());
    await publishArticle(ctx({ clusterId: 'espresso-basics', clusterRole: 'spoke' }), deps());
    expect(clusters['espresso-basics'].spokes).toEqual([{ slug: 'how-to-dial-in-espresso-at-home', anchorText: 'dial in espresso' }]);
    expect(clusters['espresso-basics'].status).toBe('in-progress');
    expect((await store.getPost('how-to-dial-in-espresso-at-home'))).toMatchObject({ cluster: 'espresso-basics', role: 'spoke' });
  });

  it('makes a hub the cluster hub and demotes the previous hub to a spoke', async () => {
    await store.savePost({ slug: 'old-hub', title: 'The old hub', body: 'x', status: 'published', cluster: 'espresso-basics', role: 'hub' });
    clusters['espresso-basics'] = { ...clusters['espresso-basics'], hubSlug: 'old-hub', status: 'in-progress' };
    await publishArticle(ctx({ title: 'Espresso basics: the complete guide', clusterId: 'espresso-basics', clusterRole: 'hub', type: 'hub-article' }), deps());
    expect(clusters['espresso-basics'].hubSlug).toBe('espresso-basics-the-complete-guide');
    expect(clusters['espresso-basics'].spokes).toEqual([{ slug: 'old-hub', anchorText: 'The old hub' }]);
    expect((await store.getPost('old-hub', { status: 'published' }))?.role).toBe('spoke');
    // a hub has no category of its own unless its cluster names one
    expect((await store.getPost('espresso-basics-the-complete-guide'))?.category).toBeUndefined();
  });

  it('saves without a cluster when the registry does not know the id', async () => {
    await publishArticle(ctx({ clusterId: 'nope', clusterRole: 'spoke' }), deps());
    const p = (await store.getPost('how-to-dial-in-espresso-at-home'))!;
    expect(p.cluster).toBeUndefined();
    expect(p.role).toBe('standalone');
    expect(logs.join('\n')).toMatch(/not in clusters\.json/);
  });
});
