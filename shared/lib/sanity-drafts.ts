/**
 * Classify a draft post against its published counterpart so
 * CLI tools can decide whether it is safe to discard or publish without a human
 * diffing in Studio.
 *
 * Why this exists: optimize-meta / optimize-content create drafts by cloning the
 * full published document. Anything that later patches the published body
 * (link-patch, manual edits) makes that draft a stale snapshot — publishing it
 * from Studio silently reverts those edits. Classification makes that visible.
 */

import type { PostRecord } from '../content/types.js';
import { linkHrefs, portableTextToPlain, type PtBlock } from './portable-text.js';

export type DraftKind =
  /** No field differs — the draft carries nothing. */
  | 'redundant'
  /** Only title, excerpt and/or meta fields differ; body identical. */
  | 'meta-only'
  /** Body text identical but the draft is missing links the published body has (older clone). */
  | 'stale-body'
  /** Real content differences that need human review. */
  | 'edited'
  /** Draft with no published counterpart (never published). */
  | 'orphan';

export interface DraftClassification {
  kind: DraftKind;
  /** Fields that differ (excluding _id/_rev/_createdAt/_updatedAt). */
  diffFields: string[];
  /** True when the rendered body text is identical (or body is unchanged). */
  bodyTextIdentical: boolean;
  /** Links present in the published body but not in the draft. */
  linksOnlyInPublished: string[];
  /** Links present in the draft body but not in published. */
  linksOnlyInDraft: string[];
  /** Discarding loses nothing that is not already live. */
  safeToDiscard: boolean;
  /** Publishing cannot revert anything on the live document. */
  safeToPublish: boolean;
}

const SYSTEM_FIELDS = new Set(['_id', '_rev', '_createdAt', '_updatedAt']);
const META_FIELDS = new Set(['title', 'excerpt', 'metaTitle', 'metaDescription']);

type Doc = Record<string, unknown> & { body?: PtBlock[] };

export function classifyDraft(published: Doc | null | undefined, draft: Doc): DraftClassification {
  if (!published) {
    return {
      kind: 'orphan',
      diffFields: [],
      bodyTextIdentical: true,
      linksOnlyInPublished: [],
      linksOnlyInDraft: [],
      safeToDiscard: false,
      safeToPublish: true,
    };
  }

  const keys = new Set([...Object.keys(published), ...Object.keys(draft)]);
  const diffFields: string[] = [];
  for (const k of keys) {
    if (SYSTEM_FIELDS.has(k)) continue;
    if (JSON.stringify(published[k]) !== JSON.stringify(draft[k])) diffFields.push(k);
  }
  diffFields.sort();

  const bodyDiffers = diffFields.includes('body');
  const bodyTextIdentical =
    !bodyDiffers || portableTextToPlain(published.body || []) === portableTextToPlain(draft.body || []);

  return finishClassification({
    diffFields,
    bodyDiffers,
    bodyTextIdentical,
    pubLinks: new Set(linkHrefs(published.body || [])),
    draftLinks: new Set(linkHrefs(draft.body || [])),
  });
}

interface ClassificationInput {
  diffFields: string[];
  bodyDiffers: boolean;
  bodyTextIdentical: boolean;
  pubLinks: Set<string>;
  draftLinks: Set<string>;
}

function finishClassification(i: ClassificationInput): DraftClassification {
  const { diffFields, bodyDiffers, bodyTextIdentical } = i;
  const linksOnlyInPublished = [...i.pubLinks].filter((h) => !i.draftLinks.has(h));
  const linksOnlyInDraft = [...i.draftLinks].filter((h) => !i.pubLinks.has(h));

  const nonBody = diffFields.filter((f) => f !== 'body');
  const onlyMetaOutsideBody = nonBody.every((f) => META_FIELDS.has(f));
  const metaDiffers = nonBody.some((f) => META_FIELDS.has(f));

  let kind: DraftKind;
  if (diffFields.length === 0) kind = 'redundant';
  else if (!bodyDiffers && onlyMetaOutsideBody) kind = 'meta-only';
  else if (bodyDiffers && bodyTextIdentical && linksOnlyInDraft.length === 0 && onlyMetaOutsideBody) kind = 'stale-body';
  else kind = 'edited';

  return {
    kind,
    diffFields,
    bodyTextIdentical,
    linksOnlyInPublished,
    linksOnlyInDraft,
    // A stale clone is only discardable when it holds no unpublished meta proposal.
    safeToDiscard: kind === 'redundant' || (kind === 'stale-body' && !metaDiffers),
    safeToPublish: kind === 'redundant' || kind === 'meta-only',
  };
}

const POST_FIELDS = [
  'title', 'excerpt', 'metaTitle', 'metaDescription', 'body', 'publishedAt', 'category', 'tags', 'cluster', 'role', 'faq',
] as const;

const MD_LINK = /\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g;
const mdLinkHrefs = (md: string) => [...md.matchAll(MD_LINK)].map((m) => m[2]);
const mdPlain = (md: string) => md.replace(MD_LINK, '$1').replace(/\s+/g, ' ').trim();

/**
 * Same classification as `classifyDraft`, for posts read through the content store (Markdown
 * bodies). `draft` is the draft copy, `published` the live one (null when never published).
 */
export function classifyPostDraft(published: PostRecord | null | undefined, draft: PostRecord): DraftClassification {
  if (!published) return classifyDraft(null, {});
  const norm = (p: PostRecord, f: (typeof POST_FIELDS)[number]) =>
    JSON.stringify(f === 'body' ? p.body.replace(/\s+$/, '') : p[f] ?? null);
  const diffFields = POST_FIELDS.filter((f) => norm(published, f) !== norm(draft, f)).sort() as string[];
  const bodyDiffers = diffFields.includes('body');
  return finishClassification({
    diffFields,
    bodyDiffers,
    bodyTextIdentical: !bodyDiffers || mdPlain(published.body) === mdPlain(draft.body),
    pubLinks: new Set(mdLinkHrefs(published.body)),
    draftLinks: new Set(mdLinkHrefs(draft.body)),
  });
}

export function describeDraft(c: DraftClassification): string {
  switch (c.kind) {
    case 'redundant':
      return 'identical to published — safe to discard';
    case 'meta-only':
      return `title/excerpt/meta only (${c.diffFields.join(', ')}) — safe to publish`;
    case 'stale-body':
      return `stale clone: body text identical but missing ${c.linksOnlyInPublished.length} live link(s) — publishing would revert them`;
    case 'edited':
      return `content differs (${c.diffFields.join(', ')}) — review in Studio`;
    case 'orphan':
      return 'never published';
  }
}
