import { nanoid } from 'nanoid';

/**
 * The `post` document the toolkit writes, built in one place so the shape can
 * be checked against the schema (shared/schema-contract.ts) without a Sanity
 * write. Field names and value shapes mirror @aeo-seo-toolkit/sanity-schema.
 *
 * Callers: the Sanity content store (shared/content/sanity-store.ts).
 * shared/lib/__tests__/post-document.test.ts pins the document it produces.
 */
export type PostRole = 'hub' | 'spoke' | 'standalone';

export interface PostDocumentInput {
  /** Full document id, including the `drafts.` prefix for a draft. */
  id: string;
  title: string;
  slug: string;
  body: any[];
  excerpt?: string;
  /** `<title>` override. Omitted from the document when unset. */
  metaTitle?: string;
  metaDescription?: string;
  publishedAt: string;
  /** Freeform tags. */
  tags?: string[];
  /** Category document id (a strong reference). */
  categoryId?: string;
  faq?: { question: string; answer: string }[];
  coverImage?: { assetId: string; alt: string };
  /**
   * hub / spoke / standalone. Set at build time, or patched on after a cluster sync.
   */
  role?: PostRole;
  /**
   * topicCluster document id, written verbatim as a weak reference (the
   * schema declares `cluster` weak so a draft post can point at it). The
   * caller decides whether to strip a `drafts.` prefix.
   */
  clusterId?: string;
}

export interface PostDocument {
  _id: string;
  _type: 'post';
  title: string;
  slug: { _type: 'slug'; current: string };
  body: any[];
  excerpt?: string;
  metaTitle?: string;
  metaDescription?: string;
  publishedAt: string;
  tags: string[];
  role?: PostRole;
  category?: { _type: 'reference'; _ref: string };
  cluster?: { _type: 'reference'; _ref: string; _weak: true };
  faq?: { _type: 'faqItem'; _key: string; question: string; answer: string }[];
  mainImage?: { _type: 'image'; asset: { _type: 'reference'; _ref: string }; alt: string };
}

export function buildPostDocument(input: PostDocumentInput): PostDocument {
  const doc: PostDocument = {
    _id: input.id,
    _type: 'post',
    title: input.title,
    slug: { _type: 'slug', current: input.slug },
    body: input.body,
    excerpt: input.excerpt,
    publishedAt: input.publishedAt,
    tags: input.tags ?? [],
  };

  if (input.metaTitle) doc.metaTitle = input.metaTitle;
  if (input.metaDescription) doc.metaDescription = input.metaDescription;

  if (input.role) {
    doc.role = input.role;
  }

  if (input.categoryId) {
    doc.category = { _type: 'reference', _ref: input.categoryId };
  }

  if (input.clusterId) {
    doc.cluster = { _type: 'reference', _ref: input.clusterId, _weak: true };
  }

  if (input.faq && input.faq.length > 0) {
    doc.faq = input.faq.map((item) => ({
      _type: 'faqItem' as const,
      _key: nanoid(12),
      question: item.question,
      answer: item.answer,
    }));
  }

  if (input.coverImage) {
    doc.mainImage = {
      _type: 'image',
      asset: { _type: 'reference', _ref: input.coverImage.assetId },
      alt: input.coverImage.alt,
    };
  }

  return doc;
}
