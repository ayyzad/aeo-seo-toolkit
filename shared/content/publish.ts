import { getContentStore } from './index.js';
import type { ContentStore, PostRecord, PostRole } from './types.js';
import { updateArticle } from '../db.js';
import { addSpoke, getCluster, updateCluster, type ClusterDef } from '../lib/cluster-registry.js';
import { generateSlug } from '../lib/slug.js';
import { validateInternalLinksMarkdown } from '../lib/validate-internal-links.js';
import type { StageContext } from '../pipeline/types.js';

/**
 * The built-in publisher, used when a site config does not set `publish`.
 *
 * It turns the pipeline's finished article into a post and saves it as a DRAFT through the site's
 * content store (a `<slug>.draft.md` file, or a `drafts.*` Sanity document), so nothing goes live
 * without a person promoting it (`npm run drafts -- --publish <slug>`). It then keeps the topic
 * cluster registry (clusters.json) in step: a spoke is registered under its cluster, and a new
 * hub takes over from the old one, which is demoted to a spoke.
 *
 * The brief's excerpt is the SERP meta description, so it is stored as `excerpt` (the field
 * `optimize-meta` reads and rewrites). `metaTitle` / `metaDescription` stay unset until you set them.
 */

/** The side effects publishing has, injectable so tests need neither a database nor a clusters.json. */
export interface PublishDeps {
  store: ContentStore;
  getCluster(siteId: string, clusterId: string): ClusterDef | null;
  addSpoke(siteId: string, clusterId: string, spoke: { slug: string; anchorText: string }): void;
  updateCluster(siteId: string, clusterId: string, updates: Partial<ClusterDef>): void;
  recordDocId(siteId: string, runId: number, id: string): void;
  now(): string;
  log(message: string): void;
}

const ROLES: PostRole[] = ['hub', 'spoke', 'standalone'];
const asRole = (v: unknown): PostRole => (ROLES.includes(v as PostRole) ? (v as PostRole) : 'standalone');

/** A slug no published post uses. A draft with the same slug is a retry of this run, so it is reused. */
async function freeSlug(store: ContentStore, base: string): Promise<string> {
  let slug = base;
  for (let n = 2; await store.getPost(slug, { status: 'published' }); n++) slug = `${base}-${n}`;
  return slug;
}

/** The category slug for a post: its cluster's category when it has one, else its content type. */
function categoryFor(contentType: string, cluster: ClusterDef | null): string | undefined {
  if (cluster?.category) return cluster.category;
  // A hub is a format, not a topic: without a cluster category it stays uncategorised.
  if (contentType === 'hub-article') return undefined;
  return generateSlug(contentType) || undefined;
}

export async function publishArticle(ctx: StageContext, overrides: Partial<PublishDeps> = {}): Promise<void> {
  const deps: PublishDeps = {
    store: overrides.store ?? (await getContentStore(ctx.site)),
    getCluster: overrides.getCluster ?? getCluster,
    addSpoke: overrides.addSpoke ?? addSpoke,
    updateCluster: overrides.updateCluster ?? updateCluster,
    recordDocId: overrides.recordDocId ?? ((siteId, runId, id) => updateArticle(siteId, runId, { sanityDocId: id })),
    now: overrides.now ?? (() => new Date().toISOString()),
    log: overrides.log ?? ((m) => console.log(m)),
  };
  const { site, run, article } = ctx;
  const { store } = deps;

  const brief = article.brief;
  if (!brief) throw new Error('Cannot publish: the run has no content brief');
  if (!article.articleMarkdown?.trim()) throw new Error('Cannot publish: the run has no article body');

  const title = brief.title.trim();
  const slug = await freeSlug(store, generateSlug(title));

  // Internal /blog/ links were written from slugs the model guessed: check them against real posts.
  const knownSlugs = await store.listSlugs({ status: 'any' });
  const links = validateInternalLinksMarkdown(article.articleMarkdown, knownSlugs, { siteDomain: site.domain });
  for (const f of links.fixed) deps.log(`  Link slug corrected: ${f.from} -> ${f.to}`);
  for (const s of links.stripped) deps.log(`  Link removed (no such post): /blog/${s}`);

  const clusterId = run.clusterId ?? undefined;
  const cluster = clusterId ? deps.getCluster(site.id, clusterId) : null;
  if (clusterId && !cluster) deps.log(`  Cluster "${clusterId}" is not in clusters.json: saving the post without a cluster`);
  const role: PostRole = cluster ? asRole(run.clusterRole) : 'standalone';

  const post: PostRecord = {
    slug,
    title,
    body: links.body,
    status: 'draft',
    excerpt: brief.excerpt?.trim() || undefined,
    publishedAt: deps.now(),
    category: categoryFor(run.type, cluster),
    tags: (brief.lsiKeywords ?? []).slice(0, 5),
    cluster: cluster?.id,
    role,
    faq: article.faq && article.faq.length ? article.faq : undefined,
  };

  const { id } = await store.savePost(post);
  deps.recordDocId(site.id, run.id, id);
  deps.log(`  Saved draft "${slug}" (${store.kind}: ${id})`);

  if (cluster) await syncCluster(deps, site.id, cluster, slug, title, brief.targetKeyword, role);
}

/**
 * Keep clusters.json in step with the post just saved.
 *  - spoke: registered under its cluster (once), anchored on the target keyword.
 *  - hub: becomes the cluster's hub. A previous, different hub is demoted: it moves into the
 *    spokes and its post's role is set to `spoke`.
 *  - standalone: nothing to register.
 */
async function syncCluster(
  deps: PublishDeps,
  siteId: string,
  cluster: ClusterDef,
  slug: string,
  title: string,
  targetKeyword: string | undefined,
  role: PostRole,
): Promise<void> {
  if (role === 'spoke') {
    if (cluster.hubSlug !== slug) deps.addSpoke(siteId, cluster.id, { slug, anchorText: targetKeyword?.trim() || title });
    if (cluster.status === 'planning') deps.updateCluster(siteId, cluster.id, { status: 'in-progress' });
    deps.log(`  Cluster ${cluster.id}: registered spoke ${slug}`);
    return;
  }
  if (role !== 'hub') return;

  const previousHub = cluster.hubSlug && cluster.hubSlug !== slug ? cluster.hubSlug : null;
  let spokes = (cluster.spokes ?? []).filter((s) => s.slug !== slug);
  if (previousHub && !spokes.some((s) => s.slug === previousHub)) {
    const old = await deps.store.getPost(previousHub, { status: 'any' });
    spokes = [...spokes, { slug: previousHub, anchorText: old?.title ?? previousHub }];
    if (old) {
      try {
        await deps.store.updatePost(previousHub, { role: 'spoke' }, { status: old.status });
        deps.log(`  Previous hub ${previousHub} demoted to a spoke`);
      } catch (err: any) {
        deps.log(`  Could not demote previous hub ${previousHub}: ${err.message}`);
      }
    }
  }
  deps.updateCluster(siteId, cluster.id, { hubSlug: slug, spokes, status: 'in-progress' });
  deps.log(`  Cluster ${cluster.id}: ${slug} is now the hub`);
}
