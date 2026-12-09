/**
 * The content store: the one interface everything that reads or writes posts goes through,
 * so a site can publish to Markdown files or to Sanity without any command knowing which.
 *
 * Bodies are Markdown strings on this interface. The Sanity store converts to and from
 * Portable Text at the edge (shared/lib/markdown-to-portable-text.ts, portable-text-to-markdown.ts).
 */
export type PostStatus = 'draft' | 'published';
export type PostRole = 'hub' | 'spoke' | 'standalone';

export interface FaqItem { question: string; answer: string }

export interface PostRecord {
  /** URL slug, unique per store. The identity of a post. */
  slug: string;
  title: string;
  /** Markdown. */
  body: string;
  status: PostStatus;
  excerpt?: string;
  /** `<title>` override; falls back to `title` when unset. */
  metaTitle?: string;
  metaDescription?: string;
  publishedAt?: string;
  updatedAt?: string;
  /** Category slug. */
  category?: string;
  tags?: string[];
  /** Topic cluster id (clusters.json `id`). */
  cluster?: string;
  role?: PostRole;
  faq?: FaqItem[];
  /** Store-native id (Sanity `_id`, or the file path for Markdown). Informational. */
  id?: string;
}

export interface ClusterRecord {
  id: string;
  title: string;
  /** Slug of the hub / pillar post, if one exists. */
  pillar?: string;
  /** Slugs of the spoke posts. */
  spokes: string[];
}

export type StatusFilter = PostStatus | 'any';

export interface ContentStore {
  readonly kind: 'markdown' | 'sanity';

  /** Every post, newest published first. `status` defaults to `published`. A draft shadows nothing: it is its own row. */
  listPosts(opts?: { status?: StatusFilter }): Promise<PostRecord[]>;
  listSlugs(opts?: { status?: StatusFilter }): Promise<string[]>;

  /** One post by slug. With `status` unset, a draft wins over the published copy (what a human is editing). */
  getPost(slug: string, opts?: { status?: StatusFilter }): Promise<PostRecord | null>;

  /** Create or fully replace the post at `post.slug` with `post.status`. Returns the store-native id. */
  savePost(post: PostRecord): Promise<{ id: string }>;

  /**
   * Change fields on an existing post. Edits the published copy when there is one and
   * `status` is omitted or `published`; pass `status: 'draft'` to edit the draft copy.
   * Throws if the post does not exist.
   */
  updatePost(slug: string, patch: Partial<Omit<PostRecord, 'slug' | 'status'>>, opts?: { status?: PostStatus }): Promise<void>;

  /** Promote a draft to published (replacing the published copy). No-op error if no draft. */
  publishDraft(slug: string): Promise<void>;
  /** Delete the draft copy only. */
  discardDraft(slug: string): Promise<void>;

  /** Topic clusters, derived from the posts' `cluster` + `role` and the store's cluster documents. */
  listClusters(): Promise<ClusterRecord[]>;
}
