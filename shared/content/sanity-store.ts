import { markdownToPortableText } from '../lib/markdown-to-portable-text.js';
import { portableTextToMarkdown } from '../lib/portable-text-to-markdown.js';
import { buildPostDocument } from '../lib/post-document.js';
import { getSanityClient } from '../lib/sanity-client.js';
import type { SanityConfig } from '../sites/types.js';
import type { ClusterRecord, ContentStore, PostRecord, PostStatus, StatusFilter } from './types.js';

/**
 * The slice of the Sanity client the store uses. The real client satisfies it; tests pass a fake.
 * Every read must see drafts, so the real client is built with `perspective: 'raw'` (apiVersion
 * 2025 and later default to `published`, which hides `drafts.*`).
 */
export interface SanityClientLike {
  fetch<T = any>(query: string, params?: Record<string, unknown>): Promise<T>;
  createOrReplace(doc: Record<string, any>): Promise<unknown>;
  delete(id: string): Promise<unknown>;
  transaction(): SanityTransactionLike;
}
export interface SanityTransactionLike {
  createOrReplace(doc: Record<string, any>): SanityTransactionLike;
  delete(id: string): SanityTransactionLike;
  commit(): Promise<unknown>;
}

const DRAFT_PREFIX = 'drafts.';
const baseId = (id: string) => (id.startsWith(DRAFT_PREFIX) ? id.slice(DRAFT_PREFIX.length) : id);
const isDraftId = (id: string) => id.startsWith(DRAFT_PREFIX);
const safeId = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '-');

/** Document fields the store reads and writes. Anything else on a document (mainImage, relatedPosts, custom fields) is carried over untouched. */
const MODELED_FIELDS = new Set([
  'title', 'slug', 'body', 'excerpt', 'metaTitle', 'metaDescription', 'publishedAt',
  'tags', 'category', 'cluster', 'role', 'faq',
]);
const SYSTEM_FIELDS = new Set(['_id', '_type', '_rev', '_createdAt', '_updatedAt']);
/** Dropped when a draft is promoted: the server owns these. */
const SERVER_FIELDS = new Set(['_rev', '_createdAt', '_updatedAt']);

type Doc = Record<string, any>;

const titleCase = (slug: string) => slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const normalizeMarkdown = (md: string) => md.replace(/\s+$/, '') + '\n';

export class SanityContentStore implements ContentStore {
  readonly kind = 'sanity' as const;
  private readonly client: SanityClientLike;

  constructor(
    config: SanityConfig,
    client?: SanityClientLike,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {
    this.client = client ?? (getSanityClient(config).withConfig({ perspective: 'raw' }) as unknown as SanityClientLike);
  }

  // ---- lookups -----------------------------------------------------------------------------

  private async postDocs(slug?: string): Promise<Doc[]> {
    return slug === undefined
      ? this.client.fetch<Doc[]>('*[_type == "post"]')
      : this.client.fetch<Doc[]>('*[_type == "post" && slug.current == $slug]', { slug });
  }

  private async categoryMaps() {
    const docs = await this.client.fetch<Doc[]>('*[_type == "category"]');
    const slugById = new Map<string, string>();
    const idBySlug = new Map<string, string>();
    for (const c of docs) {
      const slug = c.slug?.current as string | undefined;
      if (!slug) continue;
      slugById.set(baseId(c._id), slug);
      if (!isDraftId(c._id) || !idBySlug.has(slug)) idBySlug.set(slug, baseId(c._id));
    }
    return { slugById, idBySlug };
  }

  private async clusterSlugById(): Promise<Map<string, string>> {
    const docs = await this.client.fetch<Doc[]>('*[_type == "topicCluster"]');
    return new Map(docs.filter((c) => c.slug?.current).map((c) => [baseId(c._id), c.slug.current as string]));
  }

  private toRecord(doc: Doc, categories: Map<string, string>, clusters: Map<string, string>): PostRecord {
    const status: PostStatus = isDraftId(doc._id) ? 'draft' : 'published';
    const catRef = doc.category?._ref ? baseId(doc.category._ref as string) : undefined;
    const clusterRef = doc.cluster?._ref ? baseId(doc.cluster._ref as string) : undefined;
    return {
      slug: doc.slug?.current ?? baseId(doc._id),
      title: doc.title ?? '',
      body: normalizeMarkdown(portableTextToMarkdown(doc.body ?? [])),
      status,
      excerpt: doc.excerpt || undefined,
      metaTitle: doc.metaTitle || undefined,
      metaDescription: doc.metaDescription || undefined,
      publishedAt: doc.publishedAt || undefined,
      updatedAt: doc._updatedAt || undefined,
      category: catRef ? categories.get(catRef) : undefined,
      tags: Array.isArray(doc.tags) ? doc.tags : undefined,
      cluster: clusterRef ? clusters.get(clusterRef) ?? clusterRef.replace(/^cluster-/, '') : undefined,
      role: doc.role || undefined,
      faq: Array.isArray(doc.faq) && doc.faq.length
        ? doc.faq.map((f: Doc) => ({ question: f.question ?? '', answer: f.answer ?? '' }))
        : undefined,
      id: doc._id,
    };
  }

  private async records(docs: Doc[]): Promise<PostRecord[]> {
    const [{ slugById }, clusters] = await Promise.all([this.categoryMaps(), this.clusterSlugById()]);
    return docs.map((d) => this.toRecord(d, slugById, clusters));
  }

  // ---- ContentStore ------------------------------------------------------------------------

  async listPosts(opts: { status?: StatusFilter } = {}): Promise<PostRecord[]> {
    const want = opts.status ?? 'published';
    const docs = (await this.postDocs()).filter(
      (d) => want === 'any' || (want === 'draft') === isDraftId(d._id),
    );
    const rows = await this.records(docs);
    return rows.sort(
      (a, b) =>
        (b.publishedAt ?? b.updatedAt ?? '').localeCompare(a.publishedAt ?? a.updatedAt ?? '') ||
        a.slug.localeCompare(b.slug),
    );
  }

  async listSlugs(opts: { status?: StatusFilter } = {}): Promise<string[]> {
    return [...new Set((await this.listPosts(opts)).map((p) => p.slug))];
  }

  async getPost(slug: string, opts: { status?: StatusFilter } = {}): Promise<PostRecord | null> {
    const want = opts.status ?? 'any';
    const docs = await this.postDocs(slug);
    const pick = (status: PostStatus) => docs.find((d) => isDraftId(d._id) === (status === 'draft'));
    const order: PostStatus[] = want === 'any' ? ['draft', 'published'] : [want];
    for (const status of order) {
      const doc = pick(status);
      if (doc) return (await this.records([doc]))[0];
    }
    return null;
  }

  async savePost(post: PostRecord): Promise<{ id: string }> {
    const docs = await this.postDocs(post.slug);
    const published = docs.find((d) => !isDraftId(d._id));
    const draft = docs.find((d) => isDraftId(d._id));
    const pubId = published?._id ?? (draft ? baseId(draft._id) : `post-${safeId(post.slug)}`);
    const id = post.status === 'draft' ? `${DRAFT_PREFIX}${pubId}` : pubId;
    // A new draft of a published post starts from the published document, so fields this store
    // does not model (mainImage, relatedPosts, custom fields) are not lost when it goes live.
    const existing = post.status === 'draft' ? draft ?? published : published;

    const categoryId = post.category ? await this.ensureCategory(post.category) : undefined;
    const clusterId = post.cluster ? `cluster-${safeId(post.cluster)}` : undefined;

    const built = buildPostDocument({
      id,
      title: post.title,
      slug: post.slug,
      body: this.bodyFor(post.body, existing),
      excerpt: post.excerpt,
      metaTitle: post.metaTitle,
      metaDescription: post.metaDescription,
      publishedAt: post.publishedAt ?? existing?.publishedAt ?? this.now(),
      tags: post.tags,
      categoryId,
      clusterId,
      role: post.role,
      faq: post.faq,
    });

    await this.client.createOrReplace({ ...carriedFields(existing), ...built });
    return { id };
  }

  async updatePost(
    slug: string,
    patch: Partial<Omit<PostRecord, 'slug' | 'status'>>,
    opts: { status?: PostStatus } = {},
  ): Promise<void> {
    const status = opts.status ?? ((await this.getPost(slug, { status: 'published' })) ? 'published' : 'draft');
    const current = await this.getPost(slug, { status });
    if (!current) throw new Error(`No ${status} post "${slug}" in Sanity`);
    await this.savePost({ ...current, ...patch, slug, status });
  }

  async publishDraft(slug: string): Promise<void> {
    const docs = await this.postDocs(slug);
    const draft = docs.find((d) => isDraftId(d._id));
    if (!draft) throw new Error(`No draft for "${slug}" to publish`);
    const published = docs.find((d) => !isDraftId(d._id));
    const pubId = baseId(draft._id);
    const live = {
      ...stripSystem(draft),
      _id: pubId,
      _type: 'post',
      publishedAt: published?.publishedAt ?? draft.publishedAt ?? this.now(),
    };
    await this.client.transaction().createOrReplace(live).delete(draft._id).commit();
  }

  async discardDraft(slug: string): Promise<void> {
    const draft = (await this.postDocs(slug)).find((d) => isDraftId(d._id));
    if (draft) await this.client.delete(draft._id);
  }

  async listClusters(): Promise<ClusterRecord[]> {
    const [docs, posts] = await Promise.all([
      this.client.fetch<Doc[]>('*[_type == "topicCluster"]'),
      this.client.fetch<Doc[]>('*[_type == "post"]{_id, slug}'),
    ]);
    const slugOfPost = new Map<string, string>();
    for (const p of posts) if (p.slug?.current) slugOfPost.set(baseId(p._id), p.slug.current);
    const refSlug = (ref?: { _ref?: string }) => (ref?._ref ? slugOfPost.get(baseId(ref._ref)) : undefined);

    // A draft of a cluster is what a person is editing; it wins over the published copy.
    const byBase = new Map<string, Doc>();
    for (const d of docs) {
      const key = baseId(d._id);
      if (!byBase.has(key) || isDraftId(d._id)) byBase.set(key, d);
    }
    return [...byBase.values()]
      .map((d) => {
        const pillar = refSlug(d.pillarPost);
        const spokes = ((d.spokes as Doc[] | undefined) ?? [])
          .map((s) => refSlug(s.post))
          .filter((s): s is string => Boolean(s));
        return {
          id: d.slug?.current ?? baseId(d._id).replace(/^cluster-/, ''),
          title: d.title ?? '',
          ...(pillar ? { pillar } : {}),
          spokes,
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  // ---- helpers -----------------------------------------------------------------------------

  /**
   * Portable Text for a Markdown body. When the Markdown is what the existing body already renders
   * to, the existing blocks are reused so a metadata-only edit never rewrites (or re-keys) the body.
   */
  private bodyFor(markdown: string, existing?: Doc): any[] {
    if (existing?.body && normalizeMarkdown(portableTextToMarkdown(existing.body)) === normalizeMarkdown(markdown)) {
      return existing.body;
    }
    return markdownToPortableText(markdown);
  }

  /** The id of the category document for a slug, creating a published one when it does not exist yet. */
  private async ensureCategory(slug: string): Promise<string> {
    const { idBySlug } = await this.categoryMaps();
    const found = idBySlug.get(slug);
    if (found) return found;
    const id = `category-${safeId(slug)}`;
    await this.client.createOrReplace({
      _id: id,
      _type: 'category',
      title: titleCase(slug),
      slug: { _type: 'slug', current: slug },
    });
    return id;
  }
}

function stripSystem(doc: Doc): Doc {
  return Object.fromEntries(Object.entries(doc).filter(([k]) => !SERVER_FIELDS.has(k)));
}

/** Fields on an existing document that this store does not model, to be kept on rewrite. */
function carriedFields(existing?: Doc): Doc {
  if (!existing) return {};
  return Object.fromEntries(
    Object.entries(existing).filter(([k]) => !SYSTEM_FIELDS.has(k) && !MODELED_FIELDS.has(k)),
  );
}
