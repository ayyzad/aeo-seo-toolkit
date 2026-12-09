import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { draftsDirFor } from '../../shared/content/index.js';
import { getArticle, updateArticle } from '../../shared/db.js';
import type { SiteConfig } from '../../shared/sites/types.js';
import type { StageContext } from '../../shared/pipeline/types.js';
import { applyLinkHygiene } from '../lib/link-hygiene.js';
import { companyProblems } from '../lib/never-name.js';
import {
  MAX_RETAINED_SHARE,
  READY_STATUS,
  bodyProblems,
  parseDraft,
  retainedFromDraft,
} from '../lib/draft-file.js';
import { neverNameOf } from '../lib/never-name-list.js';

/** Thrown when the rewrite is not finished (status is not `ready`); the runner waits instead of failing. */
export class RewritePending extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RewritePending';
  }
}

/**
 * Locate a run's draft. The stored path first; if the file was renamed or
 * moved inside the drafts folder, the one whose properties name this run.
 */
export function findDraftFile(site: SiteConfig, runId: number, storedPath: string | null | undefined): string | null {
  if (storedPath && existsSync(storedPath)) return storedPath;
  const dir = draftsDirFor(site);
  if (!existsSync(dir)) return null;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.md')) continue;
    const path = resolve(dir, name);
    try {
      const { props } = parseDraft(readFileSync(path, 'utf-8'));
      if (props.site === site.id && Number(props.run) === runId) return path;
    } catch {
      // Not a draft file, or one with its marker removed; skip it here.
    }
  }
  return null;
}

/**
 * Read the human rewrite back from the drafts folder. From here on the body is
 * theirs: later stages add links and a FAQ but never change its words.
 */
export async function runRewrite(ctx: StageContext): Promise<void> {
  const { run, site, options } = ctx;
  const article = getArticle(run.site, run.id);
  if (!article.brief) throw new Error('Cannot read the rewrite: no content brief found');

  const path = findDraftFile(site, run.id, article.draftPath);
  if (!path) {
    throw new Error(`No draft file for run #${run.id} in ${draftsDirFor(site)}. It was deleted, or moved out of the drafts folder.`);
  }

  const { props, body } = parseDraft(readFileSync(path, 'utf-8'));
  if (props.status !== READY_STATUS) {
    throw new RewritePending(`Run #${run.id} is waiting for the rewrite (set status: ready in the file when done): ${path}`);
  }

  const problems = [
    ...bodyProblems(body),
    ...companyProblems([props.title, props.excerpt, body].filter(Boolean).join('\n\n'), neverNameOf(site)),
  ];
  if (problems.length > 0) {
    throw new Error(`The rewrite for run #${run.id} needs a fix before it can publish:\n- ${problems.join('\n- ')}`);
  }

  const draft = article.draftMarkdown ?? article.articleMarkdown ?? '';
  const retained = retainedFromDraft(draft, body);
  if (retained.share > MAX_RETAINED_SHARE && !options.acceptRetained) {
    const sample = retained.sentences.slice(0, 5).map((s) => `  "${s}"`).join('\n');
    throw new Error(
      `${Math.round(retained.share * 100)}% of the draft's sentences are still word for word in the body ` +
        `(limit ${Math.round(MAX_RETAINED_SHARE * 100)}%). Rewrite them, or pass --accept-retained if keeping them is deliberate. For example:\n${sample}`,
    );
  }

  // Title and excerpt are editable in the file's properties; the brief keeps everything else.
  const brief = {
    ...article.brief,
    title: props.title?.trim() || article.brief.title,
    excerpt: props.excerpt?.trim() || article.brief.excerpt,
  };

  updateArticle(run.site, run.id, {
    brief,
    articleMarkdown: applyLinkHygiene(body),
    draftPath: path,
  });

  if (options.verbose) {
    console.log(`    Read the rewrite from ${path} (${Math.round(retained.share * 100)}% of draft sentences kept verbatim)`);
  }
}
