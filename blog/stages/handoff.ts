import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { draftsDirFor } from '../../shared/content/index.js';
import { getArticle, updateArticle } from '../../shared/db.js';
import { listDone, listQueue } from '../../shared/lib/queue.js';
import type { StageContext } from '../../shared/pipeline/types.js';
import { draftFileName, renderDraft, type TopicPlan } from '../lib/draft-file.js';

/**
 * The queue entry this run came from, for its planning fields (audience,
 * angle, link target). smart-next moves the entry to done only after the
 * pipeline returns, so look in the queue first, then in done by run id.
 */
export function findTopicPlan(siteId: string, runId: number, clusterId: string | null, keywords: string | null): TopicPlan | undefined {
  const queueId = clusterId ?? '_standalone';
  let entry: Record<string, unknown> | undefined;
  try {
    entry =
      listQueue(siteId, queueId).find((e) => keywords && e.keywords === keywords) ??
      listDone(siteId, queueId).find((e) => e.runId === runId);
  } catch {
    return undefined;
  }
  if (!entry) return undefined;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const paa = Array.isArray(entry.peopleAlsoAsk) ? entry.peopleAlsoAsk.filter((q): q is string => typeof q === 'string') : [];
  return {
    audience: str(entry.audience),
    tier: str(entry.tier),
    fit: str(entry.fit),
    angle: str(entry.angle),
    linkTo: str(entry.linkTo),
    serpNote: str(entry.serpNote),
    peopleAlsoAsk: paa,
  };
}

/**
 * Write the draft to the site's drafts folder for a human rewrite. The runner
 * stops the run here; `finish` resumes it once the file is marked ready.
 *
 * An existing file for this run is never overwritten: it may already hold the
 * editor's changes.
 */
export async function runHandoff(ctx: StageContext): Promise<void> {
  const { run, site } = ctx;
  const article = getArticle(run.site, run.id);
  if (!article.brief || !article.articleMarkdown) {
    throw new Error('Cannot hand off: missing brief or draft');
  }

  if (article.draftPath && existsSync(article.draftPath)) return;

  const dir = draftsDirFor(site);
  mkdirSync(dir, { recursive: true });
  const path = resolve(dir, draftFileName(article.brief.title, run.id));
  if (!existsSync(path)) {
    const plan = findTopicPlan(run.site, run.id, run.clusterId, run.keywords);
    writeFileSync(path, renderDraft({ site, run, brief: article.brief, body: article.articleMarkdown, plan }));
  }
  updateArticle(run.site, run.id, { draftPath: path, draftMarkdown: article.articleMarkdown });
}
