import { beforeEach, describe, expect, it } from 'vitest';
import { SanityContentStore, type SanityClientLike, type SanityTransactionLike } from '../sanity-store.js';
import type { PostRecord } from '../types.js';

type Doc = Record<string, any>;

/** An in-memory stand-in for the Sanity client. It understands the handful of queries the store sends. */
class FakeClient implements SanityClientLike {
  docs = new Map<string, Doc>();
  constructor(seed: Doc[] = []) { for (const d of seed) this.docs.set(d._id, structuredClone(d)); }

  async fetch<T>(query: string, params: Record<string, unknown> = {}): Promise<T> {
    const type = query.match(/_type == "(\w+)"/)?.[1];
    let rows = [...this.docs.values()].filter((d) => d._type === type);
    if (query.includes('slug.current == $slug')) rows = rows.filter((d) => d.slug?.current === params.slug);
    return structuredClone(rows) as T;
  }
  async createOrReplace(doc: Doc) { this.docs.set(doc._id, { ...structuredClone(doc), _updatedAt: '2026-02-01T00:00:00Z' }); return doc; }
  async delete(id: string) { this.docs.delete(id); return {}; }
  transaction(): SanityTransactionLike {
    const ops: (() => void)[] = [];
    const tx: SanityTransactionLike = {
      createOrReplace: (doc) => { ops.push(() => void this.docs.set(doc._id, structuredClone(doc))); return tx; },
      delete: (id) => { ops.push(() => void this.docs.delete(id)); return tx; },
      commit: async () => { ops.forEach((o) => o()); return {}; },
    };
    return tx;
  }
}

const NOW = '2026-03-01T00:00:00.000Z';
const config = { projectId: 'p', dataset: 'production', apiToken: 't' };
const mk = (client: FakeClient) => new SanityContentStore(config, client, () => NOW);

const block = (text: string, key = 'b1') => ({
  _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }],
});

const publishedDoc = (over: Doc = {}): Doc => ({
  _id: 'post-pressure', _type: 'post', title: 'Espresso pressure', slug: { _type: 'slug', current: 'espresso-pressure' },
  body: [block('Nine bar is the target.')], excerpt: 'Why 9 bar', publishedAt: '2026-01-01T00:00:00.000Z', tags: ['espresso'],
  mainImage: { _type: 'image', asset: { _type: 'reference', _ref: 'image-abc-1x1-png' }, alt: 'Cover' },
  _updatedAt: '2026-01-02T00:00:00Z', ...over,
});

const post = (over: Partial<PostRecord> = {}): PostRecord => ({
  slug: 'steam-wand', title: 'Using a steam wand', body: '## Steam\n\nPurge the wand first.\n', status: 'published', ...over,
});

let client: FakeClient;
let store: SanityContentStore;
beforeEach(() => { client = new FakeClient(); store = mk(client); });

describe('SanityContentStore: reading', () => {
  beforeEach(() => {
    client = new FakeClient([
      publishedDoc(),
      publishedDoc({ _id: 'drafts.post-pressure', title: 'Pending title', metaTitle: 'Pending meta' }),
      publishedDoc({ _id: 'post-old', slug: { _type: 'slug', current: 'older' }, title: 'Older', publishedAt: '2025-01-01T00:00:00.000Z' }),
      { _id: 'category-guides', _type: 'category', title: 'Guides', slug: { _type: 'slug', current: 'guides' } },
      { _id: 'cluster-espresso-basics', _type: 'topicCluster', title: 'Espresso basics', slug: { _type: 'slug', current: 'espresso-basics' } },
    ]);
    store = mk(client);
  });

  it('lists published posts newest first and keeps drafts out unless asked', async () => {
    expect(await store.listSlugs()).toEqual(['espresso-pressure', 'older']);
    expect((await store.listPosts({ status: 'draft' })).map((p) => p.title)).toEqual(['Pending title']);
    expect(await store.listPosts({ status: 'any' })).toHaveLength(3);
  });

  it('getPost prefers the draft, and can be pinned to either copy', async () => {
    expect((await store.getPost('espresso-pressure'))?.title).toBe('Pending title');
    expect((await store.getPost('espresso-pressure', { status: 'published' }))?.title).toBe('Espresso pressure');
    expect(await store.getPost('missing')).toBeNull();
  });

  it('converts the body to Markdown and maps metadata, category and cluster back to slugs', async () => {
    client.docs.get('post-pressure')!.category = { _type: 'reference', _ref: 'category-guides' };
    client.docs.get('post-pressure')!.cluster = { _type: 'reference', _ref: 'cluster-espresso-basics', _weak: true };
    client.docs.get('post-pressure')!.role = 'hub';
    client.docs.get('post-pressure')!.faq = [{ _type: 'faqItem', _key: 'f1', question: 'Q?', answer: 'A.' }];
    const p = (await store.getPost('espresso-pressure', { status: 'published' }))!;
    expect(p.body).toBe('Nine bar is the target.\n');
    expect(p).toMatchObject({
      status: 'published', category: 'guides', cluster: 'espresso-basics', role: 'hub', tags: ['espresso'],
      excerpt: 'Why 9 bar', id: 'post-pressure', faq: [{ question: 'Q?', answer: 'A.' }],
    });
  });
});

describe('SanityContentStore: writing', () => {
  it('saves a published post as a post document with a Portable Text body, and creates its category', async () => {
    const { id } = await store.savePost(post({
      category: 'guides', cluster: 'espresso-basics', role: 'spoke', tags: ['steam'], metaTitle: 'Steam wand tips',
      metaDescription: 'How to use a steam wand.', faq: [{ question: 'Q?', answer: 'A.' }], publishedAt: '2026-02-02T00:00:00.000Z',
    }));
    expect(id).toBe('post-steam-wand');
    const doc = client.docs.get(id)!;
    expect(doc).toMatchObject({
      _type: 'post', title: 'Using a steam wand', slug: { _type: 'slug', current: 'steam-wand' }, tags: ['steam'], role: 'spoke',
      metaTitle: 'Steam wand tips', metaDescription: 'How to use a steam wand.', publishedAt: '2026-02-02T00:00:00.000Z',
      category: { _type: 'reference', _ref: 'category-guides' },
      cluster: { _type: 'reference', _ref: 'cluster-espresso-basics', _weak: true },
    });
    expect(doc.body.map((b: Doc) => b._type)).toEqual(['block', 'block']);
    expect(doc.body[0].style).toBe('h2');
    expect(doc.faq[0]).toMatchObject({ _type: 'faqItem', question: 'Q?', answer: 'A.' });
    expect(client.docs.get('category-guides')).toMatchObject({ _type: 'category', title: 'Guides', slug: { current: 'guides' } });
  });

  it('reuses an existing category document instead of creating another', async () => {
    client = new FakeClient([{ _id: 'abc123', _type: 'category', title: 'Guides', slug: { _type: 'slug', current: 'guides' } }]);
    store = mk(client);
    await store.savePost(post({ category: 'guides' }));
    expect(client.docs.get('post-steam-wand')!.category._ref).toBe('abc123');
    expect([...client.docs.keys()].filter((k) => k.startsWith('category-'))).toEqual([]);
  });

  it('writes a draft under drafts.<id> and leaves the published copy alone', async () => {
    client = new FakeClient([publishedDoc()]);
    store = mk(client);
    const { id } = await store.savePost({ ...(await store.getPost('espresso-pressure'))!, title: 'New title', status: 'draft' });
    expect(id).toBe('drafts.post-pressure');
    expect(client.docs.get('post-pressure')!.title).toBe('Espresso pressure');
    expect(client.docs.get('drafts.post-pressure')!.title).toBe('New title');
  });

  it('a draft of a published post keeps fields the store does not model, and reuses the unchanged body', async () => {
    client = new FakeClient([publishedDoc()]);
    store = mk(client);
    const current = (await store.getPost('espresso-pressure'))!;
    await store.savePost({ ...current, status: 'draft', metaTitle: 'Better meta title' });
    const draft = client.docs.get('drafts.post-pressure')!;
    expect(draft.mainImage.alt).toBe('Cover');
    expect(draft.body).toEqual(client.docs.get('post-pressure')!.body);
    expect(draft.metaTitle).toBe('Better meta title');
  });

  it('updatePost edits the published copy by default, the draft on request, and throws when missing', async () => {
    client = new FakeClient([publishedDoc(), publishedDoc({ _id: 'drafts.post-pressure', title: 'Draft title' })]);
    store = mk(client);
    await store.updatePost('espresso-pressure', { metaDescription: 'Live meta' });
    expect(client.docs.get('post-pressure')!.metaDescription).toBe('Live meta');
    expect(client.docs.get('post-pressure')!.mainImage).toBeTruthy();
    expect(client.docs.get('drafts.post-pressure')!.metaDescription).toBeUndefined();
    await store.updatePost('espresso-pressure', { title: 'Draft v2' }, { status: 'draft' });
    expect(client.docs.get('drafts.post-pressure')!.title).toBe('Draft v2');
    await expect(store.updatePost('nope', { title: 'x' })).rejects.toThrow(/nope/);
  });

  it('updatePost with a new body converts Markdown to Portable Text', async () => {
    client = new FakeClient([publishedDoc()]);
    store = mk(client);
    await store.updatePost('espresso-pressure', { body: '## New section\n\nFresh text.\n' });
    const body = client.docs.get('post-pressure')!.body;
    expect(body[0].style).toBe('h2');
    expect(body[1].children[0].text).toBe('Fresh text.');
  });

  it('publishDraft promotes the draft over the published copy and removes the draft', async () => {
    client = new FakeClient([publishedDoc(), publishedDoc({ _id: 'drafts.post-pressure', title: 'Ready to go', _rev: 'r1' })]);
    store = mk(client);
    await store.publishDraft('espresso-pressure');
    expect(client.docs.has('drafts.post-pressure')).toBe(false);
    const live = client.docs.get('post-pressure')!;
    expect(live.title).toBe('Ready to go');
    expect(live.publishedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(live._rev).toBeUndefined();
    await expect(store.publishDraft('espresso-pressure')).rejects.toThrow(/No draft/);
  });

  it('publishDraft on a never-published draft stamps publishedAt when the draft has none', async () => {
    client = new FakeClient([{ _id: 'drafts.post-new', _type: 'post', title: 'New', slug: { _type: 'slug', current: 'new' }, body: [] }]);
    store = mk(client);
    await store.publishDraft('new');
    expect(client.docs.get('post-new')!.publishedAt).toBe(NOW);
  });

  it('discardDraft deletes only the draft', async () => {
    client = new FakeClient([publishedDoc(), publishedDoc({ _id: 'drafts.post-pressure' })]);
    store = mk(client);
    await store.discardDraft('espresso-pressure');
    expect([...client.docs.keys()]).toEqual(['post-pressure']);
    await expect(store.discardDraft('espresso-pressure')).resolves.toBeUndefined();
  });

  it('round-trips a post through save and get', async () => {
    await store.savePost(post({ status: 'draft', tags: ['a', 'b'], excerpt: 'Short.' }));
    const back = (await store.getPost('steam-wand'))!;
    expect(back).toMatchObject({ slug: 'steam-wand', status: 'draft', title: 'Using a steam wand', tags: ['a', 'b'], excerpt: 'Short.' });
    expect(back.body).toBe('## Steam\n\nPurge the wand first.\n');
  });
});

describe('SanityContentStore: clusters', () => {
  it('lists clusters from topicCluster documents, resolving pillar and spokes to slugs', async () => {
    client = new FakeClient([
      publishedDoc({ _id: 'post-hub', slug: { _type: 'slug', current: 'espresso-hub' } }),
      publishedDoc({ _id: 'post-a', slug: { _type: 'slug', current: 'spoke-a' } }),
      publishedDoc({ _id: 'drafts.post-b', slug: { _type: 'slug', current: 'spoke-b' } }),
      {
        _id: 'cluster-espresso-basics', _type: 'topicCluster', title: 'Espresso basics', slug: { _type: 'slug', current: 'espresso-basics' },
        pillarPost: { _type: 'reference', _ref: 'post-hub', _weak: true },
        spokes: [
          { _type: 'spokeEntry', _key: '1', post: { _type: 'reference', _ref: 'post-a', _weak: true }, anchorText: 'a' },
          { _type: 'spokeEntry', _key: '2', post: { _type: 'reference', _ref: 'post-b', _weak: true }, anchorText: 'b' },
          { _type: 'spokeEntry', _key: '3', post: { _type: 'reference', _ref: 'post-gone', _weak: true }, anchorText: 'gone' },
        ],
      },
      { _id: 'cluster-empty', _type: 'topicCluster', title: 'Empty', slug: { _type: 'slug', current: 'empty' } },
    ]);
    store = mk(client);
    expect(await store.listClusters()).toEqual([
      { id: 'empty', title: 'Empty', spokes: [] },
      { id: 'espresso-basics', title: 'Espresso basics', pillar: 'espresso-hub', spokes: ['spoke-a', 'spoke-b'] },
    ]);
  });
});
