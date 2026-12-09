#!/usr/bin/env tsx
/**
 * Internal Link Audit — verify the hub-and-spoke graph actually exists in your posts
 *
 * No AI calls, no GSC — reads post bodies through the site's content store + the local cluster registry.
 *
 * clusters.json *declares* the hub-and-spoke structure and `link-patch` *can* write
 * the links, but nothing has verified that the links are really in the published
 * bodies. This closes that loop: it walks every post's Markdown links,
 * builds the actual internal link graph, and diffs it against what clusters.json
 * claims should exist.
 *
 * Reports:
 *   · orphans          — published posts with zero inbound internal links
 *   · hub gaps         — spokes the hub fails to link to (hubs should link to all)
 *   · missing hub link — spokes that never link back up to their hub
 *   · thin spokes      — spokes below the sibling-link target (pipeline aims for 3-5)
 *   · broken links     — internal /blog/ links pointing at slugs that don't exist
 *   · registry drift   — clusters.json listing slugs with no post in the store
 *
 * Usage:
 *   npm run link-audit                          # all clusters
 *   npm run link-audit -- --cluster agentic-commerce
 *   npm run link-audit -- --include-drafts      # audit drafts too (default: published only)
 *   npm run link-audit -- --min-sibling-links 3
 *   npm run link-audit -- --json
 *   npm run link-audit -- --sync-registry   # add store-clustered posts missing from clusters.json
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { getSite } from '../../shared/sites/registry.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';
import { getContentStore } from '../../shared/content/index.js';
import type { ClusterRecord, PostRecord } from '../../shared/content/types.js';
import { loadClusters, type ClusterDef, addSpoke } from '../../shared/lib/cluster-registry.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    cluster: { type: 'string' },
    'include-drafts': { type: 'boolean', default: false },
    'sync-registry': { type: 'boolean', default: false },
    'min-sibling-links': { type: 'string', default: '3' },
    json: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const clusterFilter = args.cluster as string | undefined;
const includeDrafts = (args['include-drafts'] ?? false) as boolean;
const syncRegistry = Boolean(args['sync-registry']);
const minSiblingLinks = parseInt(String(args['min-sibling-links'] ?? '3'), 10);
const asJson = (args.json ?? false) as boolean;

export interface PostNode {
  slug: string;
  title: string;
  isDraft: boolean;
  clusterId: string | null;
  role: 'hub' | 'spoke' | null;
  /** internal blog slugs this post links out to */
  outbound: Set<string>;
  /** non-blog internal links (/token, /faq, …) */
  outboundNonBlog: Set<string>;
  inbound: Set<string>;
}

export interface LinkAuditReport {
  orphans: Array<{ slug: string; title: string; clusterId: string | null }>;
  hubGaps: Array<{ clusterId: string; hubSlug: string; missingSpokes: string[] }>;
  missingHubLink: Array<{ slug: string; clusterId: string; hubSlug: string }>;
  thinSpokes: Array<{ slug: string; clusterId: string; siblingLinks: number; target: number }>;
  brokenLinks: Array<{ from: string; to: string }>;
  registryDrift: Array<{ clusterId: string; slug: string; role: 'hub' | 'spoke' }>;
  /** The store's own cluster data (post cluster + role, cluster spokes) disagreeing with clusters.json. */
  membershipDrift?: Array<{ slug: string; issue: string; detail: string }>;
  totals: { posts: number; internalLinks: number; clusters: number };
}

const MD_LINK = /(?<!!)\[[^\]]*\]\(((?:[^()\s]|\([^()]*\))+)(?:\s+"[^"]*")?\)/g;

/** Pull every internal blog slug referenced by a post's Markdown body. */
export function extractLinks(markdown: string, siteDomain: string): { blog: Set<string>; nonBlog: Set<string> } {
  const blog = new Set<string>();
  const nonBlog = new Set<string>();

  for (const m of markdown.matchAll(MD_LINK)) {
    let href = m[1].trim().replace(/^[(<]+/, '').replace(/[)>]+$/, '');
    // Normalize absolute same-site links down to a path.
    if (siteDomain && href.includes(siteDomain)) {
      href = href.replace(/^https?:\/\/[^/]+/, '');
    } else if (/^https?:\/\//i.test(href)) {
      continue; // genuinely external
    }
    if (!href.startsWith('/')) continue;

    const path = href.replace(/[?#].*$/, '').replace(/\/$/, '');
    if (path.startsWith('/blog/')) {
      const slug = path.slice('/blog/'.length);
      if (slug) blog.add(slug);
    } else if (path) {
      nonBlog.add(path);
    }
  }

  return { blog, nonBlog };
}

export function auditLinkGraph(
  nodes: Map<string, PostNode>,
  clusters: ClusterDef[],
  opts: { minSiblingLinks: number },
): LinkAuditReport {
  const orphans: LinkAuditReport['orphans'] = [];
  const hubGaps: LinkAuditReport['hubGaps'] = [];
  const missingHubLink: LinkAuditReport['missingHubLink'] = [];
  const thinSpokes: LinkAuditReport['thinSpokes'] = [];
  const brokenLinks: LinkAuditReport['brokenLinks'] = [];
  const registryDrift: LinkAuditReport['registryDrift'] = [];

  let internalLinks = 0;

  for (const node of nodes.values()) {
    internalLinks += node.outbound.size;
    for (const target of node.outbound) {
      if (!nodes.has(target)) brokenLinks.push({ from: node.slug, to: target });
    }
    if (node.inbound.size === 0) {
      orphans.push({ slug: node.slug, title: node.title, clusterId: node.clusterId });
    }
  }

  for (const cluster of clusters) {
    const spokeSlugs = (cluster.spokes ?? []).map(s => s.slug);

    // Registry drift: clusters.json naming posts that aren't in the store.
    if (cluster.hubSlug && !nodes.has(cluster.hubSlug)) {
      registryDrift.push({ clusterId: cluster.id, slug: cluster.hubSlug, role: 'hub' });
    }
    for (const slug of spokeSlugs) {
      if (!nodes.has(slug)) registryDrift.push({ clusterId: cluster.id, slug, role: 'spoke' });
    }

    // Hub should link to every spoke that exists.
    if (cluster.hubSlug) {
      const hub = nodes.get(cluster.hubSlug);
      if (hub) {
        const missing = spokeSlugs.filter(s => nodes.has(s) && !hub.outbound.has(s));
        if (missing.length > 0) {
          hubGaps.push({ clusterId: cluster.id, hubSlug: cluster.hubSlug, missingSpokes: missing });
        }
      }
    }

    // Every spoke should link up to the hub, and sideways to siblings.
    for (const slug of spokeSlugs) {
      const spoke = nodes.get(slug);
      if (!spoke) continue;

      if (cluster.hubSlug && nodes.has(cluster.hubSlug) && !spoke.outbound.has(cluster.hubSlug)) {
        missingHubLink.push({ slug, clusterId: cluster.id, hubSlug: cluster.hubSlug });
      }

      const siblingLinks = [...spoke.outbound].filter(
        t => t !== cluster.hubSlug && spokeSlugs.includes(t),
      ).length;
      // A spoke can link to at most `spokes − 1` siblings; a 2–3-spoke cluster
      // could never satisfy a flat target of 3 (15 of 19 flags were this).
      const siblingTarget = Math.min(opts.minSiblingLinks, spokeSlugs.length - 1);
      if (siblingTarget > 0 && siblingLinks < siblingTarget) {
        thinSpokes.push({ slug, clusterId: cluster.id, siblingLinks, target: siblingTarget });
      }
    }
  }

  return {
    orphans,
    hubGaps,
    missingHubLink,
    thinSpokes,
    brokenLinks,
    registryDrift,
    totals: { posts: nodes.size, internalLinks, clusters: clusters.length },
  };
}

/**
 * Membership both ways: clusters.json is the registry the tools read, but publishing and manual
 * edits only touch the store. "Registry matches store" used to compare names, not membership.
 */
export function auditMembership(
  posts: Array<Pick<PostRecord, 'slug' | 'role' | 'cluster'>>,
  storeClusters: ClusterRecord[],
  registry: ClusterDef[],
): NonNullable<LinkAuditReport['membershipDrift']> {
  const drift: NonNullable<LinkAuditReport['membershipDrift']> = [];
  const registryOf = new Map<string, { clusterId: string; role: 'hub' | 'spoke' }>();
  for (const c of registry) {
    if (c.hubSlug) registryOf.set(c.hubSlug, { clusterId: c.id, role: 'hub' });
    for (const sp of c.spokes ?? []) registryOf.set(sp.slug, { clusterId: c.id, role: 'spoke' });
  }
  const inSpokesOf = new Map<string, string[]>();
  for (const c of storeClusters) {
    for (const slug of c.spokes ?? []) {
      inSpokesOf.set(slug, [...(inSpokesOf.get(slug) ?? []), c.id]);
    }
  }
  for (const [slug, ids] of inSpokesOf) {
    if (ids.length > 1) drift.push({ slug, issue: 'in two clusters', detail: `listed in store spokes of ${ids.join(' and ')}` });
  }
  const hubsByCluster = new Map<string, string[]>();
  for (const post of posts) {
    if (!post.slug) continue;
    const reg = registryOf.get(post.slug);
    if (post.cluster && !reg) {
      drift.push({ slug: post.slug, issue: 'unregistered', detail: `store cluster ${post.cluster} (${post.role ?? 'no role'}) but not in clusters.json` });
    } else if (post.cluster && reg && reg.clusterId !== post.cluster) {
      drift.push({ slug: post.slug, issue: 'cluster mismatch', detail: `store says ${post.cluster}, clusters.json says ${reg.clusterId}` });
    } else if (!post.cluster && reg) {
      drift.push({ slug: post.slug, issue: 'no store cluster', detail: `clusters.json lists it under ${reg.clusterId}` });
    }
    if (post.role === 'hub' && post.cluster) {
      hubsByCluster.set(post.cluster, [...(hubsByCluster.get(post.cluster) ?? []), post.slug]);
    }
  }
  for (const [clusterId, hubs] of hubsByCluster) {
    if (hubs.length > 1) drift.push({ slug: hubs.join(', '), issue: 'two hubs', detail: `both have role=hub in ${clusterId}` });
  }
  for (const c of storeClusters) {
    const reg = registry.find((r) => r.id === c.id);
    if (!reg) continue;
    const regSpokes = new Set((reg.spokes ?? []).map((sp) => sp.slug));
    for (const slug of c.spokes ?? []) {
      if (slug && !regSpokes.has(slug) && reg.hubSlug !== slug) {
        drift.push({ slug, issue: 'spoke only in store', detail: `in store cluster ${c.id}.spokes but not in clusters.json` });
      }
    }
    if (c.pillar && reg.hubSlug && c.pillar !== reg.hubSlug) {
      drift.push({ slug: c.pillar, issue: 'pillar mismatch', detail: `store pillar is ${c.pillar}, clusters.json hubSlug is ${reg.hubSlug}` });
    }
  }
  return drift;
}

async function main() {
  const site = getSite(siteId);
  const store = await getContentStore(site);

  const allClusters = loadClusters(siteId);
  const clusters = clusterFilter
    ? allClusters.filter(c => c.id === clusterFilter)
    : allClusters;

  if (clusterFilter && clusters.length === 0) {
    console.error(chalk.red(`Unknown cluster "${clusterFilter}"`));
    console.error(chalk.dim(`Known: ${allClusters.map(c => c.id).join(', ')}`));
    process.exit(1);
  }

  const posts = await store.listPosts({ status: includeDrafts ? 'any' : 'published' });

  // Build nodes. When drafts are included a slug can appear twice; the published
  // copy wins so the audit reflects what is actually live.
  const nodes = new Map<string, PostNode>();
  const siteDomain = site.domain;

  for (const post of posts) {
    if (!post.slug) continue;
    const isDraft = post.status === 'draft';
    const existing = nodes.get(post.slug);
    if (existing && !existing.isDraft) continue; // keep published over draft

    const { blog, nonBlog } = extractLinks(post.body, siteDomain);
    nodes.set(post.slug, {
      slug: post.slug,
      title: post.title || post.slug,
      isDraft,
      clusterId: null,
      role: null,
      outbound: blog,
      outboundNonBlog: nonBlog,
      inbound: new Set(),
    });
  }

  // Annotate with cluster membership from the registry.
  for (const cluster of allClusters) {
    if (cluster.hubSlug && nodes.has(cluster.hubSlug)) {
      const n = nodes.get(cluster.hubSlug)!;
      n.clusterId = cluster.id;
      n.role = 'hub';
    }
    for (const spoke of cluster.spokes ?? []) {
      const n = nodes.get(spoke.slug);
      if (n) {
        n.clusterId = cluster.id;
        n.role = 'spoke';
      }
    }
  }

  // Reverse the edges.
  for (const node of nodes.values()) {
    for (const target of node.outbound) {
      nodes.get(target)?.inbound.add(node.slug);
    }
  }

  const report = auditLinkGraph(nodes, clusters, { minSiblingLinks: minSiblingLinks });

  let membershipDrift: NonNullable<LinkAuditReport['membershipDrift']> = [];
  try {
    const storeClusters = await store.listClusters();
    membershipDrift = auditMembership(posts, storeClusters, allClusters);

    // --sync-registry: the store is what the site renders, so posts it already
    // places in a registry cluster are added to clusters.json (as spokes: a
    // second role=hub post is reported, never promoted). The store is not written.
    if (syncRegistry) {
      let added = 0;
      for (const post of posts) {
        if (!post.slug || !post.cluster) continue;
        const reg = allClusters.find((r) => r.id === post.cluster);
        if (!reg) continue;
        const known = reg.hubSlug === post.slug || (reg.spokes ?? []).some((sp) => sp.slug === post.slug);
        if (known) continue;
        addSpoke(siteId, reg.id, { slug: post.slug, anchorText: post.title || post.slug });
        added++;
        console.log(chalk.green(`  + clusters.json ${reg.id} ← ${post.slug}${post.role === 'hub' ? chalk.yellow(' (role=hub in the store; registered as spoke, demote it)') : ''}`));
      }
      console.log(chalk.dim(`  --sync-registry: ${added} post(s) added to clusters.json`));
    }
  } catch (err: any) {
    console.log(chalk.dim(`  (membership audit skipped: ${String(err?.message).slice(0, 80)})`));
  }
  report.membershipDrift = membershipDrift;

  if (asJson) {
    console.log(JSON.stringify({ site: siteId, cluster: clusterFilter ?? null, includeDrafts, ...report }, null, 2));
    return;
  }

  console.log(chalk.bold(`\n=== Internal Link Audit — ${siteId} ===`));
  console.log(chalk.dim(
    `${report.totals.posts} posts · ${report.totals.internalLinks} internal blog links · ` +
    `${report.totals.clusters} cluster${report.totals.clusters === 1 ? '' : 's'}` +
    `${includeDrafts ? ' · drafts included' : ' · published only'}`,
  ));

  let n = 0;
  const section = (title: string, count: number, color = chalk.cyan) => {
    n += 1;
    console.log(color.bold(`\n${n}. ${title}`) + chalk.dim(` (${count})\n`));
  };

  section('Orphans — no inbound internal links', report.orphans.length, report.orphans.length ? chalk.red : chalk.cyan);
  if (report.orphans.length === 0) console.log(chalk.green('  None — every post has at least one inbound link'));
  for (const o of report.orphans) {
    console.log(`  ${chalk.dim(o.clusterId ?? 'no-cluster')}  ${o.slug}`);
  }

  section('Hub gaps — spokes the hub does not link to', report.hubGaps.length, report.hubGaps.length ? chalk.yellow : chalk.cyan);
  if (report.hubGaps.length === 0) console.log(chalk.green('  None — every hub links to all its live spokes'));
  for (const g of report.hubGaps) {
    console.log(`  ${chalk.bold(g.clusterId)} — hub ${chalk.dim(g.hubSlug)} misses ${g.missingSpokes.length}:`);
    for (const s of g.missingSpokes) console.log(`      ${s}`);
  }

  section('Spokes not linking back to their hub', report.missingHubLink.length, report.missingHubLink.length ? chalk.yellow : chalk.cyan);
  if (report.missingHubLink.length === 0) console.log(chalk.green('  None'));
  for (const m of report.missingHubLink) {
    console.log(`  ${chalk.dim(m.clusterId)}  ${m.slug} ${chalk.dim(`→ ${m.hubSlug}`)}`);
  }

  section(`Thin spokes — under ${minSiblingLinks} sibling links`, report.thinSpokes.length);
  if (report.thinSpokes.length === 0) console.log(chalk.green('  None'));
  for (const t of report.thinSpokes) {
    console.log(`  ${chalk.dim(t.clusterId)}  ${t.slug}  ${chalk.yellow(`${t.siblingLinks}/${t.target}`)}`);
  }

  section('Broken internal links — target slug does not exist', report.brokenLinks.length, report.brokenLinks.length ? chalk.red : chalk.cyan);
  if (report.brokenLinks.length === 0) console.log(chalk.green('  None'));
  for (const b of report.brokenLinks) {
    console.log(`  ${b.from} ${chalk.red('→')} ${b.to}`);
  }

  const membership = report.membershipDrift ?? [];
  section('Membership drift — store cluster data vs clusters.json', membership.length, membership.length ? chalk.yellow : chalk.cyan);
  if (membership.length === 0) console.log(chalk.green('  None — the store and clusters.json agree on membership'));
  for (const m of membership) console.log(`  ${chalk.yellow(m.issue.padEnd(22))} ${m.slug}  ${chalk.dim(m.detail)}`);

  section('Registry drift — clusters.json names a post the store does not have', report.registryDrift.length, report.registryDrift.length ? chalk.yellow : chalk.cyan);
  if (report.registryDrift.length === 0) console.log(chalk.green('  None — clusters.json matches the store'));
  for (const d of report.registryDrift) {
    console.log(`  ${chalk.dim(d.clusterId)}  [${d.role}] ${d.slug}`);
  }

  const issues =
    report.orphans.length + report.hubGaps.length + report.missingHubLink.length +
    report.thinSpokes.length + report.brokenLinks.length + report.registryDrift.length + (report.membershipDrift?.length ?? 0);

  console.log(chalk.bold(`\nSummary`));
  console.log(`  ${issues} issue${issues === 1 ? '' : 's'} across ${report.totals.posts} posts`);
  if (report.hubGaps.length || report.missingHubLink.length || report.thinSpokes.length) {
    console.log(chalk.dim(`  Fix linking in place: npm run link-patch -- --cluster <id>`));
  }
  console.log();
}

// Run only when invoked directly, so tests can import the pure helpers.
if (process.argv[1] && /link-audit\.[cm]?[jt]s$/.test(process.argv[1])) {
  main().catch(err => {
    console.error(chalk.red(err instanceof Error ? err.message : String(err)));
    process.exit(1);
  });
}
