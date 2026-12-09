import chalk from 'chalk';
import { getArticle, updateArticle } from '../../shared/db.js';
import { getCluster, loadLinkTargets } from '../../shared/lib/cluster-registry.js';
import { generateSlug } from '../../shared/lib/slug.js';
import type { StageContext } from '../../shared/pipeline/types.js';
import { applyLinkHygiene } from '../lib/link-hygiene.js';
import { anchorCandidates } from '../lib/link-patch-helpers.js';
import {
  linkAnchorInMarkdown,
  markdownHasLink,
  markdownToPlain,
  proposeLinkInsertions,
  type LinkTargetRef,
} from '../lib/link-insertions.js';
import { findTopicPlan } from './handoff.js';

/** Most links a spoke gets from this stage; a hub links every spoke regardless. */
const SPOKE_LINK_BUDGET = 5;

/**
 * Add the internal links the draft carried — series siblings, site pages, the
 * topic's planned link target — to the human rewrite, by wrapping phrases
 * they already wrote. Links they kept or added themselves count; nothing is
 * linked twice and no word changes.
 */
export async function runLinks(ctx: StageContext): Promise<void> {
  const { run, options } = ctx;
  const article = getArticle(run.site, run.id);
  if (!article.articleMarkdown || !article.brief) {
    throw new Error('Cannot add links: missing article or brief');
  }

  const role = article.brief.clusterRole ?? run.clusterRole ?? 'standalone';
  // The registry, not the brief: spokes published while the draft sat in the
  // drafts folder are real targets now, and the registry knows which one is the hub.
  const cluster = run.clusterId ? getCluster(run.site, run.clusterId) : null;
  const ownSlug = generateSlug(article.brief.title);
  const hub: LinkTargetRef[] =
    cluster?.hubSlug && cluster.hubSlug !== ownSlug ? [{ url: `/blog/${cluster.hubSlug}`, title: cluster.title }] : [];
  const spokes: LinkTargetRef[] = (cluster?.spokes ?? [])
    .filter((sp) => sp.slug !== ownSlug)
    .map((sp) => ({ url: `/blog/${sp.slug}`, title: sp.anchorText }));
  const siblings: LinkTargetRef[] = cluster
    ? [...hub, ...spokes]
    : (article.brief.siblingContext ?? []).map((sib) => ({
        url: `/blog/${sib.slug.replace(/^\/?blog\//, '')}`,
        title: sib.title,
      }));
  const sitePages: LinkTargetRef[] = loadLinkTargets(run.site).map((t) => ({
    url: t.slug,
    title: t.title,
    framing: t.framing,
  }));
  const plan = findTopicPlan(run.site, run.id, run.clusterId, run.keywords);
  const planned: LinkTargetRef[] =
    plan?.linkTo && plan.linkTo !== '/' && !sitePages.some((p) => p.url === plan.linkTo)
      ? [{ url: plan.linkTo, title: plan.linkTo }]
      : [];

  let markdown = article.articleMarkdown;
  const all = [...siblings, ...planned, ...sitePages];
  const unlinked = () => all.filter((t) => !markdownHasLink(markdown, t.url));
  const budget = role === 'hub' ? Math.max(siblings.length, SPOKE_LINK_BUDGET) : SPOKE_LINK_BUDGET;
  const alreadyLinked = all.length - unlinked().length;
  let added = 0;

  const apply = (anchor: string, url: string): boolean => {
    if (markdownHasLink(markdown, url)) return false;
    const next = linkAnchorInMarkdown(markdown, anchor, url);
    if (!next) return false;
    markdown = next;
    added++;
    if (options.verbose) console.log(chalk.dim(`    + "${anchor}" → ${url}`));
    return true;
  };

  const room = Math.max(0, budget - alreadyLinked);
  if (room > 0 && unlinked().length > 0) {
    const rejected: string[] = [];
    for (let pass = 0; pass < 2 && unlinked().length > 0 && added < room; pass++) {
      const proposals = await proposeLinkInsertions(markdownToPlain(markdown), unlinked(), {
        max: room - added,
        rejectedAnchors: rejected,
      });
      for (const p of proposals) {
        if (added >= room) break;
        const target = unlinked().find((t) => t.url === p.target);
        if (target && !apply(p.anchorText, target.url)) rejected.push(p.anchorText);
      }
      if (rejected.length === 0) break;
    }
  }

  // A hub must reach every spoke, and every spoke its hub. The model paraphrases
  // anchors, so fall back to phrases taken from the target's own title.
  const required = role === 'hub' ? spokes : hub;
  for (const target of required.filter((t) => !markdownHasLink(markdown, t.url))) {
    for (const candidate of anchorCandidates(target.title)) {
      if (apply(candidate, target.url)) break;
    }
  }

  const missing = required.filter((t) => !markdownHasLink(markdown, t.url));
  if (missing.length > 0) {
    console.log(
      chalk.yellow(
        `\n    No phrase in the rewrite fits a link to: ${missing.map((t) => t.url).join(', ')}. Add one by hand in Sanity if it matters.\n`,
      ),
    );
  }

  if (added > 0) updateArticle(run.site, run.id, { articleMarkdown: applyLinkHygiene(markdown) });
  if (options.verbose) console.log(chalk.dim(`    ${added} link(s) added, ${alreadyLinked} already in the rewrite`));
}
