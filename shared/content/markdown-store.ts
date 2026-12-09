import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ClusterRecord, ContentStore, PostRecord, PostStatus, StatusFilter } from './types.js';

/**
 * Markdown-file content store. One file per post:
 *   <dir>/<slug>.md          the published copy
 *   <dir>/<slug>.draft.md    a draft (new post, or a pending revision of a published one)
 *
 * Frontmatter is plain YAML where every value is written as JSON on one line
 * (`title: "Why espresso needs 9 bar"`, `tags: ["espresso","pressure"]`). JSON is valid YAML,
 * so any tool reads it, and this file needs no YAML dependency.
 */
const FIELDS = ['title', 'excerpt', 'metaTitle', 'metaDescription', 'publishedAt', 'updatedAt', 'category', 'tags', 'cluster', 'role', 'faq'] as const;

export function serializePost(post: PostRecord): string {
  const lines = ['---', `slug: ${JSON.stringify(post.slug)}`, `status: ${JSON.stringify(post.status)}`];
  for (const f of FIELDS) {
    const v = (post as unknown as Record<string, unknown>)[f];
    if (v !== undefined && v !== null && v !== '') lines.push(`${f}: ${JSON.stringify(v)}`);
  }
  lines.push('---', '', post.body.replace(/^\n+/, '').replace(/\s+$/, ''), '');
  return lines.join('\n');
}

export function parsePost(text: string, fallbackSlug: string, fallbackStatus: PostStatus): PostRecord {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const meta: Record<string, unknown> = {};
  let body = text;
  if (m) {
    body = m[2].replace(/^\n+/, '');
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
      if (!kv) continue;
      const raw = kv[2].trim();
      try { meta[kv[1]] = JSON.parse(raw); } catch { meta[kv[1]] = raw.replace(/^['"]|['"]$/g, ''); }
    }
  }
  const str = (k: string) => (typeof meta[k] === 'string' ? (meta[k] as string) : undefined);
  return {
    slug: str('slug') ?? fallbackSlug,
    title: str('title') ?? fallbackSlug,
    body: body.replace(/\s+$/, '') + '\n',
    status: fallbackStatus,
    excerpt: str('excerpt'),
    metaTitle: str('metaTitle'),
    metaDescription: str('metaDescription'),
    publishedAt: str('publishedAt'),
    updatedAt: str('updatedAt'),
    category: str('category'),
    tags: Array.isArray(meta.tags) ? (meta.tags as string[]) : undefined,
    cluster: str('cluster'),
    role: str('role') as PostRecord['role'],
    faq: Array.isArray(meta.faq) ? (meta.faq as PostRecord['faq']) : undefined,
  };
}

const slugOf = (file: string) => file.replace(/\.draft\.md$/, '').replace(/\.md$/, '');
const isDraftFile = (file: string) => file.endsWith('.draft.md');

export class MarkdownContentStore implements ContentStore {
  readonly kind = 'markdown' as const;
  constructor(private readonly dir: string, private readonly now: () => string = () => new Date().toISOString()) {}

  private path(slug: string, status: PostStatus) { return join(this.dir, `${slug}${status === 'draft' ? '.draft' : ''}.md`); }

  private readAll(): PostRecord[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((f) => f.endsWith('.md'))
      .map((f) => {
        const status: PostStatus = isDraftFile(f) ? 'draft' : 'published';
        const post = parsePost(readFileSync(join(this.dir, f), 'utf8'), slugOf(f), status);
        post.id = join(this.dir, f);
        return post;
      });
  }

  async listPosts(opts: { status?: StatusFilter } = {}): Promise<PostRecord[]> {
    const want = opts.status ?? 'published';
    return this.readAll()
      .filter((p) => want === 'any' || p.status === want)
      .sort((a, b) => (b.publishedAt ?? b.updatedAt ?? '').localeCompare(a.publishedAt ?? a.updatedAt ?? '') || a.slug.localeCompare(b.slug));
  }

  async listSlugs(opts: { status?: StatusFilter } = {}): Promise<string[]> {
    return [...new Set((await this.listPosts(opts)).map((p) => p.slug))];
  }

  async getPost(slug: string, opts: { status?: StatusFilter } = {}): Promise<PostRecord | null> {
    const want = opts.status ?? 'any';
    const order: PostStatus[] = want === 'any' ? ['draft', 'published'] : [want];
    for (const status of order) {
      const p = this.path(slug, status);
      if (existsSync(p)) {
        const post = parsePost(readFileSync(p, 'utf8'), slug, status);
        post.id = p;
        return post;
      }
    }
    return null;
  }

  async savePost(post: PostRecord): Promise<{ id: string }> {
    const p = this.path(post.slug, post.status);
    mkdirSync(dirname(p), { recursive: true });
    const record: PostRecord = { ...post, updatedAt: this.now() };
    if (post.status === 'published' && !record.publishedAt) record.publishedAt = this.now();
    writeFileSync(p, serializePost(record));
    return { id: p };
  }

  async updatePost(slug: string, patch: Partial<Omit<PostRecord, 'slug' | 'status'>>, opts: { status?: PostStatus } = {}): Promise<void> {
    const status = opts.status ?? ((await this.getPost(slug, { status: 'published' })) ? 'published' : 'draft');
    const current = await this.getPost(slug, { status });
    if (!current) throw new Error(`No ${status} post "${slug}" in ${this.dir}`);
    await this.savePost({ ...current, ...patch, slug, status });
  }

  async publishDraft(slug: string): Promise<void> {
    const draft = await this.getPost(slug, { status: 'draft' });
    if (!draft) throw new Error(`No draft for "${slug}" to publish`);
    const published = await this.getPost(slug, { status: 'published' });
    await this.savePost({ ...draft, status: 'published', publishedAt: published?.publishedAt ?? draft.publishedAt ?? this.now() });
    rmSync(this.path(slug, 'draft'), { force: true });
  }

  async discardDraft(slug: string): Promise<void> {
    rmSync(this.path(slug, 'draft'), { force: true });
  }

  async listClusters(): Promise<ClusterRecord[]> {
    const byId = new Map<string, ClusterRecord>();
    for (const p of await this.listPosts({ status: 'any' })) {
      if (!p.cluster) continue;
      const c = byId.get(p.cluster) ?? { id: p.cluster, title: p.cluster, spokes: [] };
      if (p.role === 'hub') c.pillar = p.slug;
      else if (p.role === 'spoke' && !c.spokes.includes(p.slug)) c.spokes.push(p.slug);
      byId.set(p.cluster, c);
    }
    return [...byId.values()].map((c) => ({ ...c, spokes: [...c.spokes].sort() }));
  }
}

/** Rename helper for tests and migrations. */
export function moveDraftToPublished(dir: string, slug: string) { renameSync(join(dir, `${slug}.draft.md`), join(dir, `${slug}.md`)); }
