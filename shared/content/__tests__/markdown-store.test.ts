import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MarkdownContentStore, parsePost, serializePost } from '../markdown-store.js';
import type { PostRecord } from '../types.js';

let dir: string;
let store: MarkdownContentStore;
let tick = 0;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mdstore-')); store = new MarkdownContentStore(dir, () => `2026-01-0${++tick}T00:00:00.000Z`); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const post = (over: Partial<PostRecord> = {}): PostRecord => ({ slug: 'a-post', title: 'A "quoted" post', body: '## Hi\n\nBody with: colons and "quotes".\n', status: 'published', tags: ['x', 'y'], ...over });

describe('frontmatter', () => {
  it('round-trips awkward values', () => {
    const p = post({ faq: [{ question: 'Q: why?', answer: 'Because "reasons".' }], metaDescription: 'line one --- not a fence' });
    const back = parsePost(serializePost(p), 'a-post', 'published');
    expect(back.title).toBe(p.title);
    expect(back.faq).toEqual(p.faq);
    expect(back.metaDescription).toBe(p.metaDescription);
    expect(back.body).toBe(p.body);
  });
  it('reads a hand-written file with plain YAML scalars', () => {
    const p = parsePost('---\ntitle: Plain title\nexcerpt: "Short"\n---\n\nBody\n', 'hand', 'draft');
    expect(p.title).toBe('Plain title');
    expect(p.excerpt).toBe('Short');
    expect(p.status).toBe('draft');
  });
});

describe('MarkdownContentStore', () => {
  it('saves, lists and gets posts, newest first', async () => {
    await store.savePost(post({ slug: 'old', publishedAt: '2025-01-01T00:00:00.000Z' }));
    await store.savePost(post({ slug: 'new', publishedAt: '2026-06-01T00:00:00.000Z' }));
    expect(await store.listSlugs()).toEqual(['new', 'old']);
    expect((await store.getPost('new'))?.status).toBe('published');
  });
  it('keeps a draft separate from the published copy, and the draft wins on get', async () => {
    await store.savePost(post({ title: 'Live' }));
    await store.savePost(post({ title: 'Pending edit', status: 'draft' }));
    expect((await store.getPost('a-post'))?.title).toBe('Pending edit');
    expect((await store.getPost('a-post', { status: 'published' }))?.title).toBe('Live');
    expect(await store.listSlugs()).toEqual(['a-post']);
    expect(await store.listPosts({ status: 'any' })).toHaveLength(2);
  });
  it('updatePost edits the published copy by default and the draft on request', async () => {
    await store.savePost(post());
    await store.savePost(post({ status: 'draft' }));
    await store.updatePost('a-post', { metaDescription: 'new' });
    expect((await store.getPost('a-post', { status: 'published' }))?.metaDescription).toBe('new');
    expect((await store.getPost('a-post', { status: 'draft' }))?.metaDescription).toBeUndefined();
    await store.updatePost('a-post', { excerpt: 'only draft' }, { status: 'draft' });
    expect((await store.getPost('a-post', { status: 'draft' }))?.excerpt).toBe('only draft');
  });
  it('publishDraft replaces the published copy and removes the draft, keeping publishedAt', async () => {
    await store.savePost(post({ title: 'Live', publishedAt: '2025-05-05T00:00:00.000Z' }));
    await store.savePost(post({ title: 'Revised', status: 'draft' }));
    await store.publishDraft('a-post');
    const live = await store.getPost('a-post');
    expect(live?.title).toBe('Revised');
    expect(live?.status).toBe('published');
    expect(live?.publishedAt).toBe('2025-05-05T00:00:00.000Z');
    expect(existsSync(join(dir, 'a-post.draft.md'))).toBe(false);
  });
  it('throws when updating a missing post or publishing a missing draft', async () => {
    await expect(store.updatePost('nope', { title: 'x' })).rejects.toThrow(/No draft post|No published post|No/);
    await expect(store.publishDraft('nope')).rejects.toThrow(/No draft/);
  });
  it('derives clusters from posts', async () => {
    await store.savePost(post({ slug: 'hub', cluster: 'espresso', role: 'hub' }));
    await store.savePost(post({ slug: 's1', cluster: 'espresso', role: 'spoke' }));
    await store.savePost(post({ slug: 's2', cluster: 'espresso', role: 'spoke' }));
    expect(await store.listClusters()).toEqual([{ id: 'espresso', title: 'espresso', pillar: 'hub', spokes: ['s1', 's2'] }]);
  });
});
