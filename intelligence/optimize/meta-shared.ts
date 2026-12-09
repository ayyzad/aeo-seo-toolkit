import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type MetaRecommendation =
  | 'rewrite-meta'
  | 'rewrite-excerpt' // legacy alias of rewrite-meta
  | 'rewrite-article'
  | 'retarget-keywords'
  | 'no-action';

export interface IntentAnalysis {
  classification: 'intent-match' | 'partial-match' | 'intent-mismatch';
  searcherWants: string;
  articleDelivers: string;
  recommendation: MetaRecommendation;
  /** Proposed SERP title (≤60 chars preferred). null if title is fine. */
  newTitle: string | null;
  /** Proposed meta description 120–155 chars. null if excerpt is fine. */
  newExcerpt: string | null;
  suggestedKeywords: string[] | null;
  reasoning: string;
}

export interface MetaOptimizationEntry {
  slug: string;
  title: string;
  oldTitle?: string;
  newTitle?: string | null;
  oldExcerpt: string;
  newExcerpt: string | null;
  /** Date the draft/live write was logged (yyyy-mm-dd) */
  date: string;
  /**
   * Date title/meta actually went live. Measurement clock.
   * Set via `npm run optimize-meta -- --mark-published --slug …`
   */
  publishedAt?: string;
  classification: string;
  recommendation: string;
  reasoning: string;
  /** Where changes were written */
  appliedAs?: 'draft' | 'live' | 'none';
  draftId?: string | null;
  gscAtOptimization: {
    impressions: number;
    clicks: number;
    ctr: number;
    position: number;
  };
  ga4AtOptimization?: {
    sessions: number;
    engagementRate: number;
    keyEvents: number;
  } | null;
}

export type MetaApplyMode = 'dry-run' | 'draft' | 'live';

export interface Ga4PageContext {
  sessions: number;
  engagementRate: number;
  keyEvents: number;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Recommendations that may include a title/excerpt rewrite to apply. */
export function isMetaRewriteRecommendation(rec: string | undefined | null): boolean {
  return (
    rec === 'rewrite-meta' ||
    rec === 'rewrite-excerpt' || // legacy
    rec === 'rewrite-title'
  );
}

/** True when analysis has at least one field to write. */
export function hasMetaChanges(analysis: Pick<IntentAnalysis, 'newTitle' | 'newExcerpt' | 'recommendation'>): boolean {
  if (!isMetaRewriteRecommendation(analysis.recommendation)) return false;
  return !!(analysis.newTitle?.trim() || analysis.newExcerpt?.trim());
}

/**
 * Find the most recent log entry for a slug (log may have only one per slug after
 * optimize-meta de-dupes, but older logs might not).
 */
export function findLatestOptEntry(
  log: MetaOptimizationEntry[],
  slug: string,
): MetaOptimizationEntry | undefined {
  const matches = log.filter((e) => e.slug === slug);
  if (!matches.length) return undefined;
  return matches.sort((a, b) => b.date.localeCompare(a.date))[0];
}

/**
 * Skip re-analysis when optimized within `cooldownDays` unless force is set.
 * Returns the prior entry when skip is advised.
 */
export function recentOptimization(
  log: MetaOptimizationEntry[],
  slug: string,
  opts: { cooldownDays: number; force?: boolean; now?: Date },
): MetaOptimizationEntry | null {
  if (opts.force) return null;
  const entry = findLatestOptEntry(log, slug);
  if (!entry) return null;
  const then = new Date(entry.date + 'T00:00:00Z').getTime();
  const now = (opts.now ?? new Date()).getTime();
  const days = (now - then) / 86_400_000;
  if (days < opts.cooldownDays) return entry;
  return null;
}

/** Human mode label for CLI banner. */
export function describeApplyMode(mode: MetaApplyMode): string {
  switch (mode) {
    case 'dry-run':
      return 'DRY RUN (analyze only — no writes)';
    case 'draft':
      return 'DRAFT (draft post for review — does not publish)';
    case 'live':
      return 'LIVE (patches the published post — use with care)';
  }
}

export function publishedId(docId: string): string {
  return docId.replace(/^drafts\./, '');
}

export function draftIdFor(docId: string): string {
  return `drafts.${publishedId(docId)}`;
}

// ---------------------------------------------------------------------------
// Log helpers
// ---------------------------------------------------------------------------

export function getOptLogPath(siteId: string, logName = 'meta-optimization-log.json'): string {
  return join('sites', siteId, logName);
}

export function loadOptLog<T = MetaOptimizationEntry>(
  siteId: string,
  logName = 'meta-optimization-log.json',
): T[] {
  const p = getOptLogPath(siteId, logName);
  if (!existsSync(p)) return [];
  return JSON.parse(readFileSync(p, 'utf-8'));
}

export function saveOptLog<T>(
  siteId: string,
  entries: T[],
  logName = 'meta-optimization-log.json',
): void {
  writeFileSync(getOptLogPath(siteId, logName), JSON.stringify(entries, null, 2) + '\n');
}

/** Upsert by slug (latest wins). */
export function upsertOptLogEntry(
  log: MetaOptimizationEntry[],
  entry: MetaOptimizationEntry,
): MetaOptimizationEntry[] {
  const next = log.filter((e) => e.slug !== entry.slug);
  next.push(entry);
  return next;
}

// ---------------------------------------------------------------------------
// Go-live helpers (used by `optimize-meta --publish-logged`)
// ---------------------------------------------------------------------------

/** Log entries whose proposal was written as a draft and never went live. */
export function pendingDraftEntries(log: MetaOptimizationEntry[]): MetaOptimizationEntry[] {
  return log.filter(
    (e) => e.appliedAs === 'draft' && !e.publishedAt && !!(e.newTitle?.trim() || e.newExcerpt?.trim()),
  );
}

/** The title/excerpt patch a logged proposal implies — only the fields it actually proposes. */
export function metaPatchFor(
  entry: Pick<MetaOptimizationEntry, 'newTitle' | 'newExcerpt'>,
): { title?: string; excerpt?: string } {
  const patch: { title?: string; excerpt?: string } = {};
  if (entry.newTitle?.trim()) patch.title = entry.newTitle.trim();
  if (entry.newExcerpt?.trim()) patch.excerpt = entry.newExcerpt.trim();
  return patch;
}
