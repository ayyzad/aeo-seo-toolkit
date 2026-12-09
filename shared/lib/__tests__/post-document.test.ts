import { describe, expect, it } from 'vitest';
import { buildPostDocument } from '../post-document.js';

/**
 * Pins the exact `post` document the Sanity content store writes. Every write
 * goes through buildPostDocument(), so a field added to one path shows up here and
 * in shared/schema-contract.ts, where the Studio validator sees it.
 */

const body = [
  {
    _type: 'block',
    _key: 'b1',
    style: 'normal',
    markDefs: [],
    children: [{ _type: 'span', _key: 's1', text: 'Hello', marks: [] }],
  },
];
const publishedAt = '2026-09-04T00:00:00.000Z';

const base = {
  title: 'A title',
  slug: 'a-title',
  body,
  excerpt: 'An excerpt',
  publishedAt,
};

describe('buildPostDocument — per-caller shapes', () => {
  it('full post: tags, strong category, faq, cover; role/cluster are patched on after cluster sync', () => {
    const doc = buildPostDocument({
      id: 'drafts.brewline-post',
      ...base,
      tags: ['espresso', 'grinders'],
      categoryId: 'cat-guides',
      faq: [{ question: 'Q?', answer: 'A.' }],
      coverImage: { assetId: 'image-cover', alt: 'Cover alt' },
    });

    expect(doc).toEqual({
      _id: 'drafts.brewline-post',
      _type: 'post',
      title: 'A title',
      slug: { _type: 'slug', current: 'a-title' },
      body,
      excerpt: 'An excerpt',
      publishedAt,
      tags: ['espresso', 'grinders'],
      category: { _type: 'reference', _ref: 'cat-guides' },
      faq: [{ _type: 'faqItem', _key: expect.any(String), question: 'Q?', answer: 'A.' }],
      mainImage: { _type: 'image', asset: { _type: 'reference', _ref: 'image-cover' }, alt: 'Cover alt' },
    });
    expect(doc).not.toHaveProperty('role');
    expect(doc).not.toHaveProperty('cluster');
  });

  it('role + weak cluster ref set at build time; no category, no cover', () => {
    const doc = buildPostDocument({
      id: 'drafts.role-post',
      ...base,
      role: 'spoke',
      clusterId: 'cluster-espresso-basics',
      faq: [{ question: 'Q?', answer: 'A.' }],
    });

    expect(doc).toEqual({
      _id: 'drafts.role-post',
      _type: 'post',
      title: 'A title',
      slug: { _type: 'slug', current: 'a-title' },
      body,
      excerpt: 'An excerpt',
      publishedAt,
      tags: [],
      role: 'spoke',
      cluster: { _type: 'reference', _ref: 'cluster-espresso-basics', _weak: true },
      faq: [{ _type: 'faqItem', _key: expect.any(String), question: 'Q?', answer: 'A.' }],
    });
    expect(doc).not.toHaveProperty('category');
    expect(doc).not.toHaveProperty('mainImage');
  });

  it('a site with no cluster: strong category, no role, no cluster', () => {
    const doc = buildPostDocument({
      id: 'drafts.brewline-update-post',
      ...base,
      categoryId: 'cat-news',
      faq: [{ question: 'Q?', answer: 'A.' }],
    });

    expect(doc).toEqual({
      _id: 'drafts.brewline-update-post',
      _type: 'post',
      title: 'A title',
      slug: { _type: 'slug', current: 'a-title' },
      body,
      excerpt: 'An excerpt',
      publishedAt,
      tags: [],
      category: { _type: 'reference', _ref: 'cat-news' },
      faq: [{ _type: 'faqItem', _key: expect.any(String), question: 'Q?', answer: 'A.' }],
    });
    expect(doc).not.toHaveProperty('role');
    expect(doc).not.toHaveProperty('cluster');
    expect(doc).not.toHaveProperty('mainImage');
  });

  it('spoke with everything: role spoke, strong category, cover, faq, weak cluster', () => {
    const doc = buildPostDocument({
      id: 'drafts.full-post',
      ...base,
      role: 'spoke',
      categoryId: 'cat-news',
      clusterId: 'cluster-espresso-basics',
      faq: [
        { question: 'Q1?', answer: 'A1.' },
        { question: 'Q2?', answer: 'A2.' },
      ],
      coverImage: { assetId: 'image-full', alt: 'Full alt' },
    });

    expect(doc).toEqual({
      _id: 'drafts.full-post',
      _type: 'post',
      title: 'A title',
      slug: { _type: 'slug', current: 'a-title' },
      body,
      excerpt: 'An excerpt',
      publishedAt,
      tags: [],
      role: 'spoke',
      category: { _type: 'reference', _ref: 'cat-news' },
      cluster: { _type: 'reference', _ref: 'cluster-espresso-basics', _weak: true },
      faq: [
        { _type: 'faqItem', _key: expect.any(String), question: 'Q1?', answer: 'A1.' },
        { _type: 'faqItem', _key: expect.any(String), question: 'Q2?', answer: 'A2.' },
      ],
      mainImage: { _type: 'image', asset: { _type: 'reference', _ref: 'image-full' }, alt: 'Full alt' },
    });
  });
});

describe('buildPostDocument — field rules', () => {
  it('tags defaults to []', () => {
    expect(buildPostDocument({ id: 'drafts.x', ...base }).tags).toEqual([]);
  });

  it('faq is absent when empty or omitted', () => {
    expect(buildPostDocument({ id: 'drafts.x', ...base })).not.toHaveProperty('faq');
    expect(buildPostDocument({ id: 'drafts.x', ...base, faq: [] })).not.toHaveProperty('faq');
  });

  it('every faq item carries its own _key', () => {
    const doc = buildPostDocument({
      id: 'drafts.x',
      ...base,
      faq: [
        { question: 'Q1?', answer: 'A1.' },
        { question: 'Q2?', answer: 'A2.' },
      ],
    });
    const keys = doc.faq!.map((f) => f._key);
    expect(keys.every((k) => typeof k === 'string' && k.length > 0)).toBe(true);
    expect(new Set(keys).size).toBe(2);
  });

  it('mainImage only with a cover', () => {
    expect(buildPostDocument({ id: 'drafts.x', ...base })).not.toHaveProperty('mainImage');
    expect(
      buildPostDocument({ id: 'drafts.x', ...base, coverImage: { assetId: 'image-1', alt: 'alt' } }).mainImage,
    ).toEqual({ _type: 'image', asset: { _type: 'reference', _ref: 'image-1' }, alt: 'alt' });
  });

  it('category is a strong reference, only when a category id is given', () => {
    expect(buildPostDocument({ id: 'drafts.x', ...base })).not.toHaveProperty('category');
    expect(buildPostDocument({ id: 'drafts.x', ...base, categoryId: 'cat-1' }).category).toEqual({
      _type: 'reference',
      _ref: 'cat-1',
    });
  });

  it('cluster is a weak reference { _type, _ref, _weak: true }, only when a cluster id is given', () => {
    expect(buildPostDocument({ id: 'drafts.x', ...base })).not.toHaveProperty('cluster');
    const doc = buildPostDocument({ id: 'drafts.x', ...base, clusterId: 'cluster-1' });
    expect(doc.cluster).toEqual({ _type: 'reference', _ref: 'cluster-1', _weak: true });
    expect(Object.keys(doc.cluster!).sort()).toEqual(['_ref', '_type', '_weak']);
  });

  it('cluster id is written verbatim (the caller decides whether to strip drafts.)', () => {
    const doc = buildPostDocument({ id: 'drafts.x', ...base, clusterId: 'drafts.cluster-1' });
    expect(doc.cluster!._ref).toBe('drafts.cluster-1');
  });

  it('role passes through, only when given', () => {
    expect(buildPostDocument({ id: 'drafts.x', ...base })).not.toHaveProperty('role');
    for (const role of ['hub', 'spoke', 'standalone'] as const) {
      expect(buildPostDocument({ id: 'drafts.x', ...base, role }).role).toBe(role);
    }
  });

  it('metaTitle and metaDescription are written only when given', () => {
    const plain = buildPostDocument({ id: 'drafts.x', ...base });
    expect(plain).not.toHaveProperty('metaTitle');
    expect(plain).not.toHaveProperty('metaDescription');
    const doc = buildPostDocument({ id: 'drafts.x', ...base, metaTitle: 'Meta', metaDescription: 'Desc' });
    expect(doc.metaTitle).toBe('Meta');
    expect(doc.metaDescription).toBe('Desc');
  });

  it('excerpt is optional', () => {
    const { excerpt: _omit, ...noExcerpt } = base;
    const doc = buildPostDocument({ id: 'drafts.x', ...noExcerpt });
    expect(doc.excerpt).toBeUndefined();
  });
});
