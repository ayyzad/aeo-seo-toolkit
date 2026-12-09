#!/usr/bin/env tsx
/**
 * Draft triage: list, discard, or publish draft posts from the terminal with the same checks a
 * careful human would do in the CMS. Works with any content store (Markdown files or Sanity).
 *
 * Every draft is classified against its published counterpart (see
 * shared/lib/sanity-drafts.ts): redundant, meta-only, stale-body, edited, orphan.
 * Discard/publish refuse anything that would lose unpublished content or revert
 * live edits unless --force is passed.
 *
 * Usage:
 *   npm run drafts                                   # list post drafts + classification
 *   npm run drafts -- --discard <slug>               # discard if nothing unpublished would be lost (--force to override)
 *   npm run drafts -- --discard-redundant            # discard every draft classified redundant
 *   npm run drafts -- --publish <slug>               # publish if meta-only/orphan (--force for stale-body/edited)
 *   npm run drafts -- --publish <slug> --dry-run
 *   npm run drafts -- --publish <slug> --keep-date   # keep the draft's publishedAt instead of stamping now
 *   npm run drafts -- --site <id>
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { getContentStore } from './content/index.js';
import type { ContentStore, PostRecord } from './content/types.js';
import { getSite } from './sites/registry.js';
import { DEFAULT_SITE_ID } from '../intelligence/safe-args.js';
import { classifyPostDraft, describeDraft, type DraftClassification } from './lib/sanity-drafts.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    discard: { type: 'string' },
    'discard-redundant': { type: 'boolean', default: false },
    publish: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    'keep-date': { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const discardSlug = args.discard as string | undefined;
const discardRedundant = Boolean(args['discard-redundant']);
const publishSlug = args.publish as string | undefined;
const dryRun = Boolean(args['dry-run']);
const force = Boolean(args.force);
const keepDate = Boolean(args['keep-date']);

interface DraftRow {
  slug: string;
  draft: PostRecord;
  published: PostRecord | null;
  cls: DraftClassification;
}

async function loadDrafts(store: ContentStore): Promise<DraftRow[]> {
  const drafts = await store.listPosts({ status: 'draft' });
  const rows: DraftRow[] = [];
  for (const draft of drafts) {
    const published = await store.getPost(draft.slug, { status: 'published' });
    rows.push({ slug: draft.slug, draft, published, cls: classifyPostDraft(published, draft) });
  }
  return rows;
}

function kindColor(kind: DraftClassification['kind']): (s: string) => string {
  switch (kind) {
    case 'redundant':
      return chalk.dim;
    case 'meta-only':
      return chalk.green;
    case 'stale-body':
      return chalk.yellow;
    case 'edited':
      return chalk.cyan;
    case 'orphan':
      return chalk.magenta;
  }
}

function findRow(rows: DraftRow[], slug: string): DraftRow {
  const row = rows.find((r) => r.slug === slug);
  if (!row) {
    console.error(chalk.red(`No draft for slug "${slug}"`));
    process.exit(1);
  }
  return row;
}

async function main() {
  const site = getSite(siteId);
  const store = await getContentStore(site);
  const rows = await loadDrafts(store);

  console.log(chalk.bold(`\nDrafts — ${site.displayName} (${store.kind})`));
  console.log(chalk.dim(`${rows.length} post draft(s)${dryRun ? ' · DRY RUN' : ''}\n`));

  if (discardSlug || publishSlug) {
    const row = findRow(rows, (discardSlug ?? publishSlug) as string);
    const action = discardSlug ? 'discard' : 'publish';
    const safe = discardSlug ? row.cls.safeToDiscard : row.cls.safeToPublish;
    console.log(`${kindColor(row.cls.kind)(row.cls.kind.padEnd(11))} ${row.slug}`);
    console.log(chalk.dim(`            ${describeDraft(row.cls)}`));
    if (row.cls.linksOnlyInPublished.length) {
      console.log(chalk.dim(`            live-only links: ${row.cls.linksOnlyInPublished.join(', ')}`));
    }
    if (!safe && !force) {
      console.error(
        chalk.red(
          `\nRefusing to ${action}: ${
            discardSlug ? 'the draft holds unpublished changes' : 'publishing would revert live edits or needs review'
          }. Re-run with --force if that is intended.`,
        ),
      );
      process.exit(1);
    }
    if (dryRun) {
      console.log(chalk.yellow(`\nDry run — would ${action} ${row.slug}`));
      return;
    }
    if (discardSlug) {
      await store.discardDraft(row.slug);
      console.log(chalk.green(`\nDiscarded draft ${row.slug}`));
    } else {
      // The site orders by publishedAt and emits it as datePublished; a never-published draft
      // carries its creation time, so a publish from here stamps go-live.
      const publishedAt = keepDate || row.published ? undefined : new Date().toISOString();
      if (publishedAt) await store.updatePost(row.slug, { publishedAt }, { status: 'draft' });
      await store.publishDraft(row.slug);
      console.log(chalk.green(`\nPublished ${row.slug} (draft removed${publishedAt ? `, publishedAt=${publishedAt.slice(0, 10)}` : ''})`));
    }
    return;
  }

  if (discardRedundant) {
    const redundant = rows.filter((r) => r.cls.kind === 'redundant');
    if (!redundant.length) {
      console.log(chalk.dim('No redundant drafts.'));
      return;
    }
    for (const r of redundant) {
      if (dryRun) {
        console.log(chalk.yellow(`would discard draft  ${r.slug}`));
        continue;
      }
      await store.discardDraft(r.slug);
      console.log(chalk.green(`discarded draft  ${r.slug}`));
    }
    return;
  }

  if (!rows.length) return;
  for (const r of rows) {
    const updated = String(r.draft.updatedAt ?? '').slice(0, 10) || '—';
    const pubUpdated = r.published ? String(r.published.updatedAt ?? r.published.publishedAt ?? '').slice(0, 10) || '—' : '—';
    console.log(`${kindColor(r.cls.kind)(r.cls.kind.padEnd(11))} ${r.slug}`);
    console.log(chalk.dim(`            draft ${updated} · published ${pubUpdated} · ${describeDraft(r.cls)}`));
  }
  const counts = rows.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.cls.kind]: (acc[r.cls.kind] ?? 0) + 1 }), {});
  console.log(
    chalk.dim(`\n${Object.entries(counts).map(([k, n]) => `${k}=${n}`).join(' · ')}`),
  );
  console.log(
    chalk.dim(
      'Next: npm run drafts -- --discard <slug> | --discard-redundant | --publish <slug>',
    ),
  );
}

main().catch((err) => {
  console.error(chalk.red(err.message));
  process.exit(1);
});
