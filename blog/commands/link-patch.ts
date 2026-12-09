#!/usr/bin/env tsx
/**
 * Retroactive Link Patching
 *
 * Adds internal links between existing cluster articles. For each article, Claude
 * picks 1-3 exact anchor phrases already in the body, and we wrap them in a Markdown link
 * IN PLACE in the live body (read and written through the site's content store). Only plain
 * prose is touched, so headings, code, images, tables and earlier links are preserved.
 *
 * Usage:
 *   npm run link-patch -- --cluster consumer-data-value
 *   npm run link-patch -- --all              # every cluster — run after a batch of new articles
 *   npm run link-patch -- --cluster consumer-data-value --dry-run
 *   npm run link-patch -- --cluster consumer-data-value --verbose
 */

import chalk from 'chalk';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { getContentStore } from '../../shared/content/index.js';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { DEFAULT_SITE_ID } from '../../intelligence/safe-args.js';
import { bodyHasLink, linkAnchorInMarkdown, markdownToPlain, anchorCandidates } from '../lib/link-patch-helpers.js';
import { proposeLinkInsertions, type LinkInsertion } from '../lib/link-insertions.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ClusterEntry {
  id: string;
  title: string;
  targetKeyword: string;
  description: string;
  hubSlug: string | null;
  spokes: { slug: string; anchorText: string }[];
  status: string;
}

interface LinkTarget {
  slug: string;
  title: string;
  keywords: string[];
  /** How the target must be characterised when linked (see link-targets.json). */
  framing?: string;
}

interface PatchResult {
  slug: string;
  title: string;
  linksAdded: number;
  skipped: boolean;
  reason?: string;
}

// ---------------------------------------------------------------------------
// CLI Args
// ---------------------------------------------------------------------------

const { values: args } = parseArgs({
  options: {
    cluster: { type: 'string' },
    all: { type: 'boolean', default: false },
    site: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    verbose: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const clusterId = args.cluster as string;
const runAll = Boolean(args.all);
const dryRun = args['dry-run'] as boolean;
const verbose = args.verbose as boolean;

if (!runAll && !clusterId) {
  console.error(chalk.red('Error: --cluster <id> or --all is required'));
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function loadClusters(siteId: string): ClusterEntry[] {
  const filePath = resolve(getSiteDir(siteId), 'clusters.json');
  return JSON.parse(readFileSync(filePath, 'utf-8'));
}

function loadLinkTargets(siteId: string): LinkTarget[] {
  const filePath = resolve(getSiteDir(siteId), 'link-targets.json');
  try {
    return JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch {
    return [];
  }
}

function buildSiblingContext(
  cluster: ClusterEntry,
  currentSlug: string,
  linkTargets: LinkTarget[],
): { slug: string; title: string; url: string; framing?: string }[] {
  const siblings: { slug: string; title: string; url: string; framing?: string }[] = [];

  if (cluster.hubSlug && cluster.hubSlug !== currentSlug) {
    siblings.push({ slug: cluster.hubSlug, title: cluster.title, url: `/blog/${cluster.hubSlug}` });
  }
  for (const spoke of cluster.spokes) {
    if (spoke.slug !== currentSlug) {
      siblings.push({ slug: spoke.slug, title: spoke.anchorText, url: `/blog/${spoke.slug}` });
    }
  }
  for (const target of linkTargets) {
    siblings.push({ slug: target.slug, title: target.title, url: target.slug, framing: target.framing });
  }
  return siblings;
}

/** The model proposes anchors copied from the body; nothing in the body is reworded. */
function identifyLinkInsertions(
  plainText: string,
  siblings: { slug: string; title: string; url: string; framing?: string }[],
  rejectedAnchors: string[] = [],
): Promise<LinkInsertion[]> {
  return proposeLinkInsertions(
    plainText,
    siblings.map((s) => ({ url: s.url, title: s.title, framing: s.framing })),
    { max: 3, rejectedAnchors },
  );
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function patchCluster(clusterId: string): Promise<void> {
  console.log(chalk.bold('\nRetroactive Link Patching\n'));
  console.log(`  Cluster: ${chalk.cyan(clusterId)}`);
  console.log(`  Site:    ${chalk.cyan(siteId)}`);
  console.log(dryRun ? chalk.yellow('  Mode:    DRY RUN\n') : '');

  const site = getSite(siteId);
  const clusters = loadClusters(siteId);
  const cluster = clusters.find((c) => c.id === clusterId);

  if (!cluster) {
    console.error(chalk.red(`Cluster "${clusterId}" not found in clusters.json`));
    console.log('Available:', clusters.map((c) => c.id).join(', '));
    process.exit(1);
  }

  const linkTargets = loadLinkTargets(siteId);
  const store = await getContentStore(site);

  // clusters.json slugs are only as trustworthy as the last reconciliation —
  // fetch what actually exists so a drifted entry can't become a broken link.
  // Drafts count as real targets (they are in review, not missing).
  const existingSlugs = new Set<string>((await store.listSlugs({ status: 'any' })).filter(Boolean));

  const allSlugs: string[] = [];
  if (cluster.hubSlug) allSlugs.push(cluster.hubSlug);
  for (const spoke of cluster.spokes) allSlugs.push(spoke.slug);

  if (allSlugs.length < 2) {
    console.log(chalk.yellow('Cluster has fewer than 2 articles — nothing to cross-link.'));
    return;
  }

  console.log(`  Articles in cluster: ${chalk.bold(String(allSlugs.length))}`);
  console.log(`  Link targets:        ${chalk.bold(String(linkTargets.length))}\n`);

  const results: PatchResult[] = [];

  for (const slug of allSlugs) {
    console.log(chalk.dim(`  Processing: ${slug}`));

    // The LIVE body: the published copy when there is one, otherwise the draft.
    const doc =
      (await store.getPost(slug, { status: 'published' })) ?? (await store.getPost(slug, { status: 'draft' }));
    if (!doc) {
      console.log(chalk.yellow(`    Skipped — no post for slug`));
      results.push({ slug, title: slug, linksAdded: 0, skipped: true, reason: 'No post' });
      continue;
    }
    let body = doc.body;

    // Offer Claude only blog targets that really exist; non-blog link-targets
    // (/token, /faq) are hand-maintained and pass through.
    const siblings = buildSiblingContext(cluster, slug, linkTargets).filter((s) => {
      if (!s.url.startsWith('/blog/')) return true;
      if (existingSlugs.has(s.slug)) return true;
      console.log(chalk.yellow(`    Dropping phantom target (no such post): ${s.slug}`));
      return false;
    });
    if (siblings.length === 0) {
      console.log(chalk.yellow(`    Skipped — no siblings to link to`));
      results.push({ slug, title: slug, linksAdded: 0, skipped: true, reason: 'No siblings' });
      continue;
    }

    // Skip targets this body already links to — re-runs must never double-link.
    const unlinked = siblings.filter((s) => !bodyHasLink(body, s.url));
    if (verbose && unlinked.length < siblings.length) {
      console.log(chalk.dim(`    ${siblings.length - unlinked.length} target(s) already linked`));
    }
    if (unlinked.length === 0) {
      console.log(chalk.dim(`    All targets already linked — nothing to add`));
      results.push({ slug, title: slug, linksAdded: 0, skipped: false });
      continue;
    }

    const plain = markdownToPlain(body);
    let added = 0;
    const rejected: string[] = [];
    const applyInsertions = (insertions: LinkInsertion[]) => {
      for (const ins of insertions) {
        const sib = unlinked.find((s) => s.url === ins.target || s.slug === ins.target);
        if (!sib || bodyHasLink(body, sib.url)) continue;
        const patched = linkAnchorInMarkdown(body, ins.anchorText, sib.url);
        if (patched.linked) {
          body = patched.body;
          added++;
          if (verbose) console.log(chalk.dim(`    + "${ins.anchorText}" → ${sib.url}`));
        } else {
          rejected.push(ins.anchorText);
          if (verbose) console.log(chalk.yellow(`    ? anchor not in body: "${ins.anchorText}"`));
        }
      }
    };

    applyInsertions(await identifyLinkInsertions(plain, unlinked));

    // One retry: Claude often paraphrases anchors. Tell it which phrases were
    // not found and ask again only for the targets still unlinked.
    const stillUnlinked = unlinked.filter((s) => !bodyHasLink(body, s.url));
    if (rejected.length > 0 && stillUnlinked.length > 0) {
      if (verbose) console.log(chalk.dim(`    Retrying — ${rejected.length} anchor(s) rejected, ${stillUnlinked.length} target(s) left`));
      applyInsertions(await identifyLinkInsertions(plain, stillUnlinked, [...rejected]));
    }

    // Deterministic fallback. Two model passes still leave hubs unlinked because
    // the anchors it proposes are paraphrases that appear nowhere in the body —
    // that is how a hub can sit missing several spokes across full runs.
    // These candidates come from the target's own title, so a match is real text.
    const afterRetry = unlinked.filter((s) => !bodyHasLink(body, s.url));
    for (const sib of afterRetry) {
      for (const candidate of anchorCandidates(sib.title)) {
        const patched = linkAnchorInMarkdown(body, candidate, sib.url);
        if (patched.linked) {
          body = patched.body;
          added++;
          console.log(chalk.dim(`    + "${candidate}" → ${sib.url} ${chalk.dim('(title-derived)')}`));
          break;
        }
      }
    }

    if (added === 0) {
      const why = rejected.length ? ` (rejected: ${rejected.map((r) => `"${r}"`).join(', ')})` : '';
      console.log(chalk.dim(`    No anchors matched — nothing to add${why}`));
      results.push({ slug, title: slug, linksAdded: 0, skipped: false });
      continue;
    }

    console.log(chalk.green(`    ${added} link(s) added`));

    if (dryRun) {
      results.push({ slug, title: slug, linksAdded: added, skipped: false });
      continue;
    }

    await store.updatePost(slug, { body }, { status: doc.status });
    console.log(chalk.dim(`    Patched ${doc.status} post: ${slug}`));
    results.push({ slug, title: slug, linksAdded: added, skipped: false });
  }

  // Summary
  console.log(chalk.bold('\n--- Summary ---'));
  const patched = results.filter((r) => r.linksAdded > 0);
  const skipped = results.filter((r) => r.skipped);
  const totalLinks = patched.reduce((sum, r) => sum + r.linksAdded, 0);
  console.log(`  Articles processed: ${results.length}`);
  console.log(`  Articles patched:   ${patched.length}`);
  console.log(`  Total links added:  ${totalLinks}`);
  console.log(`  Skipped:            ${skipped.length}`);
  console.log(dryRun ? chalk.yellow('\n  Dry run — no changes written.\n') : '');
}

/**
 * Hub -> spoke links are written once, when the spoke is published. Every
 * article published after its hub therefore leaves the hub permanently stale
 * (link-audit found 4 hubs missing 10 spokes between them). `--all` re-runs the
 * whole registry, which is what should follow any batch of new articles.
 */
async function main() {
  if (!runAll) {
    await patchCluster(clusterId);
    return;
  }
  const clusters = loadClusters(siteId);
  const withContent = clusters.filter((c) => (c.hubSlug ? 1 : 0) + c.spokes.length >= 2);
  console.log(
    chalk.bold(`\nLink patching ${withContent.length} cluster(s) of ${clusters.length}`) +
      chalk.dim(' — clusters with fewer than 2 articles have nothing to cross-link\n'),
  );
  for (const c of withContent) {
    await patchCluster(c.id);
  }
  console.log(chalk.bold(`\n=== All clusters processed ===\n`));
}

main().catch((err) => {
  console.error(chalk.red('Fatal error:'), err);
  process.exit(1);
});
