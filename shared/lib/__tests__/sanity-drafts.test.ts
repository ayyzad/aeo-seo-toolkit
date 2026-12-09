import { describe, it, expect } from 'vitest';
import { classifyDraft, classifyPostDraft } from '../sanity-drafts.js';
import type { PostRecord } from '../../content/types.js';
import type { PtBlock } from '../portable-text.js';

function block(text: string, links: string[] = []): PtBlock {
  const markDefs = links.map((href, i) => ({ _type: 'link', _key: `l${i}`, href }));
  return {
    _type: 'block',
    _key: 'b',
    style: 'normal',
    markDefs,
    children: [{ _type: 'span', _key: 's', text, marks: markDefs.map((m) => m._key) }],
  };
}

const base = () => ({
  _id: 'abc',
  _rev: 'r1',
  _updatedAt: '2026-08-01T00:00:00Z',
  _type: 'post',
  title: 'Old Title',
  excerpt: 'Old excerpt',
  body: [block('Hello world'), block('Second para', ['/blog/a'])],
});

describe('classifyDraft', () => {
  it('flags an identical draft as redundant and safe to discard', () => {
    const pub = base();
    const draft = { ...base(), _id: 'drafts.abc', _rev: 'r9', _updatedAt: '2026-08-02T00:00:00Z' };
    const c = classifyDraft(pub, draft);
    expect(c.kind).toBe('redundant');
    expect(c.diffFields).toEqual([]);
    expect(c.safeToDiscard).toBe(true);
    expect(c.safeToPublish).toBe(true);
  });

  it('classifies a title/excerpt-only change as meta-only and safe to publish', () => {
    const draft = { ...base(), _id: 'drafts.abc', title: 'New Title', excerpt: 'New excerpt' };
    const c = classifyDraft(base(), draft);
    expect(c.kind).toBe('meta-only');
    expect(c.diffFields).toEqual(['excerpt', 'title']);
    expect(c.safeToPublish).toBe(true);
    expect(c.safeToDiscard).toBe(false);
  });

  it('detects a stale clone whose body lacks a link that went live later', () => {
    const pub = base();
    pub.body = [block('Hello world'), block('Second para', ['/blog/a', '/blog/b'])];
    const draft = { ...base(), _id: 'drafts.abc', title: 'New Title' };
    const c = classifyDraft(pub, draft);
    expect(c.kind).toBe('stale-body');
    expect(c.bodyTextIdentical).toBe(true);
    expect(c.linksOnlyInPublished).toEqual(['/blog/b']);
    // holds an unpublished title proposal → not discardable, and publishing would revert the link
    expect(c.safeToDiscard).toBe(false);
    expect(c.safeToPublish).toBe(false);
  });

  it('allows discarding a stale clone that carries no meta proposal', () => {
    const pub = base();
    pub.body = [block('Hello world'), block('Second para', ['/blog/a', '/blog/b'])];
    const draft = { ...base(), _id: 'drafts.abc' };
    const c = classifyDraft(pub, draft);
    expect(c.kind).toBe('stale-body');
    expect(c.safeToDiscard).toBe(true);
  });

  it('treats real text changes as edited', () => {
    const draft = { ...base(), _id: 'drafts.abc', body: [block('Hello there'), block('Second para', ['/blog/a'])] };
    const c = classifyDraft(base(), draft);
    expect(c.kind).toBe('edited');
    expect(c.bodyTextIdentical).toBe(false);
    expect(c.safeToDiscard).toBe(false);
    expect(c.safeToPublish).toBe(false);
  });

  it('treats a draft with extra links as edited, not stale', () => {
    const draft = { ...base(), _id: 'drafts.abc', body: [block('Hello world', ['/blog/new']), block('Second para', ['/blog/a'])] };
    const c = classifyDraft(base(), draft);
    expect(c.kind).toBe('edited');
    expect(c.linksOnlyInDraft).toEqual(['/blog/new']);
  });

  it('treats non-meta field changes as edited', () => {
    const draft = { ...base(), _id: 'drafts.abc', cluster: { _ref: 'x' } };
    expect(classifyDraft(base(), draft).kind).toBe('edited');
  });

  it('classifies a never-published draft as orphan', () => {
    const c = classifyDraft(null, { ...base(), _id: 'drafts.new' });
    expect(c.kind).toBe('orphan');
    expect(c.safeToPublish).toBe(true);
    expect(c.safeToDiscard).toBe(false);
  });
});

describe('classifyPostDraft (store records, Markdown bodies)', () => {
  const pub = (): PostRecord => ({
    slug: 'espresso-pressure',
    title: 'Espresso pressure',
    body: 'Nine bar is the target. Read the [dialing guide](/blog/dial-in) first.\n',
    status: 'published',
    excerpt: 'Why 9 bar',
  });

  it('never-published draft is an orphan', () => {
    expect(classifyPostDraft(null, { ...pub(), status: 'draft' }).kind).toBe('orphan');
  });

  it('an identical copy is redundant even when only status and ids differ', () => {
    const c = classifyPostDraft(pub(), { ...pub(), status: 'draft', id: 'drafts.x', updatedAt: '2026-01-01' });
    expect(c.kind).toBe('redundant');
    expect(c.safeToDiscard).toBe(true);
  });

  it('title and meta changes are meta-only and safe to publish', () => {
    const c = classifyPostDraft(pub(), { ...pub(), status: 'draft', title: 'New', metaTitle: 'New meta' });
    expect(c.kind).toBe('meta-only');
    expect(c.diffFields).toEqual(['metaTitle', 'title']);
    expect(c.safeToPublish).toBe(true);
  });

  it('a draft that lost a live link is a stale-body clone', () => {
    const c = classifyPostDraft(pub(), {
      ...pub(),
      status: 'draft',
      body: 'Nine bar is the target. Read the dialing guide first.\n',
    });
    expect(c.kind).toBe('stale-body');
    expect(c.linksOnlyInPublished).toEqual(['/blog/dial-in']);
    expect(c.safeToPublish).toBe(false);
  });

  it('different body text is edited', () => {
    expect(classifyPostDraft(pub(), { ...pub(), status: 'draft', body: 'Rewritten.\n' }).kind).toBe('edited');
  });
});
