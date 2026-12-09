import { describe, expect, it } from 'vitest';
import { contractDocuments } from '../../schema-contract.js';
import { bodyMemberNames, documentFieldNames, markdownToPortableText } from '../markdown-to-portable-text.js';

const SYSTEM_KEYS = new Set(['_id', '_type', '_key', '_weak', '_ref', '_createdAt', '_updatedAt', '_rev']);

function unknownKeys(obj: Record<string, unknown>, allowed: string[]): string[] {
  return Object.keys(obj).filter((k) => !SYSTEM_KEYS.has(k) && !allowed.includes(k));
}

describe('schema contract — what the engine writes is what the schema accepts', () => {
  const [post, cluster, productPost] = contractDocuments() as Record<string, any>[];

  it('emits one document per write path: post, topicCluster, lean post', () => {
    expect(contractDocuments().map((d) => [d._id, d._type])).toEqual([
      ['drafts.schema-contract-post', 'post'],
      ['drafts.cluster-schema-contract', 'topicCluster'],
      ['drafts.schema-contract-role-post', 'post'],
    ]);
  });

  it('post uses only fields the schema defines', () => {
    expect(unknownKeys(post, documentFieldNames('post'))).toEqual([]);
  });

  it('lean post uses only fields the schema defines', () => {
    expect(unknownKeys(productPost, documentFieldNames('post'))).toEqual([]);
  });

  it('lean post carries role + weak cluster from the builder, and no cover or category', () => {
    expect(productPost.role).toBe('spoke');
    expect(productPost.cluster).toEqual({ _type: 'reference', _ref: 'cluster-schema-contract', _weak: true });
    expect(productPost.tags).toEqual([]);
    expect(productPost.faq.length).toBeGreaterThan(0);
    expect(productPost).not.toHaveProperty('mainImage');
    expect(productPost).not.toHaveProperty('category');
    expect(productPost).not.toHaveProperty('relatedPosts');
  });

  it('topicCluster uses only fields the schema defines', () => {
    expect(unknownKeys(cluster, documentFieldNames('topicCluster'))).toEqual([]);
  });

  it('post.body only contains members post.body accepts', () => {
    const allowed = bodyMemberNames('post');
    expect(allowed).toEqual(expect.arrayContaining(['block', 'table', 'image', 'codeBlock']));
    const types = (post.body as { _type: string }[]).map((b) => b._type);
    expect(types.filter((t) => !allowed.includes(t))).toEqual([]);
    // the sample exercises every member the converter can emit
    expect(new Set(types)).toEqual(new Set(['block', 'table', 'image', 'codeBlock']));
  });

  it('link marks carry href only (the stub schema used to invent linkType/openInNewTab)', () => {
    const defs = (post.body as any[]).flatMap((b) => b.markDefs ?? []);
    expect(defs.length).toBeGreaterThan(0);
    for (const d of defs) {
      expect(d._type).toBe('link');
      expect(Object.keys(d).sort()).toEqual(['_key', '_type', 'href']);
    }
  });

  it('every array member carries a _key (Studio refuses arrays without keys)', () => {
    const arrays: unknown[][] = [
      post.body,
      post.faq,
      post.relatedPosts,
      cluster.spokes,
      productPost.body,
      productPost.faq,
    ];
    for (const arr of arrays) {
      for (const item of arr as { _key?: string }[]) {
        expect(typeof item._key).toBe('string');
      }
    }
    for (const t of post.body as any[]) {
      if (t._type === 'table') for (const r of t.rows) expect(typeof r._key).toBe('string');
      if (t._type === 'block') for (const c of t.children) expect(typeof c._key).toBe('string');
    }
  });

  it('table cells are strings, image blocks reference an asset', () => {
    for (const b of post.body as any[]) {
      if (b._type === 'table') {
        for (const r of b.rows) {
          expect(r._type).toBe('tableRow');
          expect(r.cells.every((c: unknown) => typeof c === 'string')).toBe(true);
        }
      }
      if (b._type === 'image') {
        expect(b.asset).toEqual({ _type: 'reference', _ref: expect.stringMatching(/^image-/) });
      }
    }
  });

  it('metaTitle and metaDescription are schema fields and are set on the full post', () => {
    expect(documentFieldNames('post')).toEqual(expect.arrayContaining(['metaTitle', 'metaDescription']));
    expect(post.metaTitle).toBeTruthy();
    expect(post.metaDescription).toBeTruthy();
  });

  it('references are shaped the way the Studio writes them', () => {
    expect(post.category).toEqual({ _type: 'reference', _ref: expect.any(String) });
    expect(post.cluster).toEqual({ _type: 'reference', _ref: expect.any(String), _weak: true });
    expect(post.relatedPosts[0]).toMatchObject({ _type: 'reference', _weak: true });
    expect(cluster.spokes[0]).toMatchObject({ _type: 'spokeEntry', post: { _type: 'reference', _weak: true } });
  });
});
