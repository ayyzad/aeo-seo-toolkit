/** Evidence selection and comparable metrics for an intelligence brief. */

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { SUITE_STEPS } from './suites.js';

const DAY_MS = 86_400_000;
const PAID_CONTEXT_DAYS = 30;
const PRIOR_BRIEF_DAYS = 90;
const LIVE_AEO_OBSERVATION = /^aeo-live-chatgpt-\d{4}-\d{2}-\d{2}\.md$/;
const CARRIED_STEPS = new Set(SUITE_STEPS.filter((step) => step.from !== 'free').map((step) => step.script));
const TERMINAL_REPORTS = new Set([
  'health', 'ai-referrals', 'decay', 'cannibalization', 'rising-queries', 'check-meta', 'check-content',
  'link-audit', 'indexation', 'page-meta', 'optimize-content', ...CARRIED_STEPS,
  // Optional connectors (free, skipped unless their keys are set).
  'paid', 'singular', 'singular-paid', 'app-store', 'attribution',
]);
const SEEDS: Record<string, string> = {
  seo: 'seo-snapshots/latest.json',
  reddit: 'reddit-snapshots/latest.json',
  'competitor-content': 'competitor-content-snapshots/latest.json',
  'ads-intel': 'ads-intel-snapshots/latest.json',
  social: 'social-snapshots/latest.json',
  'keyword-intel': 'keyword-intel-snapshots/latest.json',
  // Optional connectors: `missing` means never configured or never pulled, not a failure.
  singular: 'singular-snapshots/latest.json',
  'app-store': 'app-store-snapshots/latest.json',
};
const PAID_REPORT_OWNERS: Record<string, string> = {
  'page-meta-proposals.md': 'page-meta',
  'citation-prospects.md': 'prospect',
  'reddit-outreach.md': 'reddit',
  'serp-reddit-outreach.md': 'serp-check',
};

export interface BriefEvidence {
  path: string;
  label: string;
  origin: 'current' | 'carried';
  runStartedAt: string;
  script?: string;
}

export interface SeedCoverage {
  seed: string;
  state: 'current' | 'carried' | 'stale' | 'missing' | 'degraded';
  generatedAt?: string;
  ageDays?: number;
  health?: string;
  window?: string;
}

export interface BriefContext {
  sources: BriefEvidence[];
  seeds: SeedCoverage[];
  paidProducers: Array<{ script: string; state: 'current' | 'carried' | 'missing'; runStartedAt?: string; ageDays?: number }>;
  priorBrief?: { path: string; runStartedAt: string };
  excluded: string[];
}

function readJson(path: string): Record<string, any> | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>;
  } catch {
    return null;
  }
}

function runStartedAt(runDir: string): string {
  const manifest = readJson(join(runDir, 'manifest.json'));
  if (typeof manifest?.startedAt === 'string' && !Number.isNaN(Date.parse(manifest.startedAt))) {
    return manifest.startedAt;
  }
  const readme = join(runDir, 'README.md');
  const match = existsSync(readme) ? readFileSync(readme, 'utf8').match(/^Started: (.+)$/m) : null;
  return match?.[1] && !Number.isNaN(Date.parse(match[1]))
    ? match[1]
    : statSync(runDir).birthtime.toISOString();
}

function listRuns(runDir: string): Array<{ dir: string; startedAt: string }> {
  const siteRoot = dirname(runDir);
  return readdirSync(siteRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(siteRoot, entry.name, 'README.md')))
    .map((entry) => ({ dir: join(siteRoot, entry.name), startedAt: runStartedAt(join(siteRoot, entry.name)) }))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

function walkMarkdown(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const paths: string[] = [];
  const visit = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && entry.name.endsWith('.md')) paths.push(path);
    }
  };
  visit(dir);
  return paths.sort();
}

function stepScript(name: string): string | undefined {
  return name.match(/^\d+-(.+)\.txt$/)?.[1];
}

function stepSucceeded(runDir: string, script: string): boolean {
  const steps = readJson(join(runDir, 'manifest.json'))?.steps;
  if (!Array.isArray(steps)) return true; // Older exported runs have no manifest.
  return steps.some((step) => step.script === script && step.status === 'ran');
}

export function collectBriefContext(runDir: string, siteDir: string, now = new Date()): BriefContext {
  const currentStartedAt = runStartedAt(runDir);
  const sources: BriefEvidence[] = [];
  const excluded: string[] = [];
  const currentScripts = new Set<string>();

  for (const path of walkMarkdown(join(runDir, 'reports'))) {
    sources.push({ path, label: relative(runDir, path), origin: 'current', runStartedAt: currentStartedAt });
  }
  const stepsDir = join(runDir, 'steps');
  if (existsSync(stepsDir)) {
    for (const name of readdirSync(stepsDir).sort()) {
      const script = stepScript(name);
      if (!script) continue;
      if (!stepSucceeded(runDir, script)) {
        excluded.push(`${basename(runDir)}/${name}: step did not succeed`);
        continue;
      }
      currentScripts.add(script);
      if (TERMINAL_REPORTS.has(script)) {
        const path = join(stepsDir, name);
        sources.push({ path, label: relative(runDir, path), origin: 'current', runStartedAt: currentStartedAt, script });
      }
    }
  }

  const priorRuns = listRuns(runDir).filter((run) => run.dir !== runDir && run.startedAt < currentStartedAt);
  const carriedScripts = new Set<string>();
  const carriedLabels = new Set<string>();
  const carriedReportOwners = new Set<string>();
  let hasLiveAeoObservation = sources.some((source) => LIVE_AEO_OBSERVATION.test(basename(source.label)));
  for (const run of priorRuns) {
    const ageDays = (now.getTime() - Date.parse(run.startedAt)) / DAY_MS;
    if (ageDays > PAID_CONTEXT_DAYS) {
      excluded.push(`${basename(run.dir)}: older than ${PAID_CONTEXT_DAYS} days for paid context`);
      continue;
    }
    const olderSteps = join(run.dir, 'steps');
    if (existsSync(olderSteps)) {
      for (const name of readdirSync(olderSteps).sort()) {
        const script = stepScript(name);
        if (!script || !CARRIED_STEPS.has(script) || currentScripts.has(script) || carriedScripts.has(script)) continue;
        if (!stepSucceeded(run.dir, script)) {
          excluded.push(`${basename(run.dir)}/${name}: step did not succeed`);
          continue;
        }
        carriedScripts.add(script);
        const path = join(olderSteps, name);
        sources.push({ path, label: `${basename(run.dir)}/${relative(run.dir, path)}`, origin: 'carried', runStartedAt: run.startedAt, script });
      }
    }
    for (const path of walkMarkdown(join(run.dir, 'reports'))) {
      const label = relative(run.dir, path);
      if (label.startsWith('reports/research/') && LIVE_AEO_OBSERVATION.test(basename(label)) && !hasLiveAeoObservation) {
        sources.push({ path, label: `${basename(run.dir)}/${label}`, origin: 'carried', runStartedAt: run.startedAt });
        hasLiveAeoObservation = true;
        continue;
      }
      const owner = label.startsWith('reports/aeo-reports/') ? 'aeo-monitor'
        : label.startsWith('reports/research/') ? PAID_REPORT_OWNERS[basename(label)] : undefined;
      if (!owner || currentScripts.has(owner) || carriedReportOwners.has(owner) ||
        carriedLabels.has(label) || existsSync(join(runDir, label))) continue;
      if (!stepSucceeded(run.dir, owner)) {
        excluded.push(`${basename(run.dir)}/${label}: producing step did not succeed`);
        continue;
      }
      carriedLabels.add(label);
      carriedReportOwners.add(owner);
      sources.push({ path, label: `${basename(run.dir)}/${label}`, origin: 'carried', runStartedAt: run.startedAt });
    }
  }

  const priorBriefRun = priorRuns.find((run) =>
    (now.getTime() - Date.parse(run.startedAt)) / DAY_MS <= PRIOR_BRIEF_DAYS && existsSync(join(run.dir, 'intel-brief.md')),
  );
  const priorBrief = priorBriefRun
    ? { path: join(priorBriefRun.dir, 'intel-brief.md'), runStartedAt: priorBriefRun.startedAt }
    : undefined;

  const seeds = Object.entries(SEEDS).map(([seed, name]): SeedCoverage => {
    const path = join(siteDir, name);
    const data = readJson(path);
    if (!data) return { seed, state: 'missing' };
    const generatedAt = data.meta?.generatedAt || data.manifest?.generatedAt || data.generatedAt;
    const ageDays = generatedAt ? (now.getTime() - Date.parse(generatedAt)) / DAY_MS : undefined;
    const health = typeof data.health === 'string' ? data.health : undefined;
    const window = data.meta?.window?.id ||
      (data.manifest?.window ? `${data.manifest.window.start}_${data.manifest.window.end}` : undefined);
    const state = health && health !== 'ok' ? 'degraded'
      : ageDays == null || !Number.isFinite(ageDays) || ageDays > PAID_CONTEXT_DAYS ? 'stale'
        : generatedAt >= currentStartedAt ? 'current' : 'carried';
    return { seed, state, generatedAt, ageDays: ageDays != null && Number.isFinite(ageDays) ? Math.round(ageDays * 10) / 10 : undefined, health, window };
  });

  const paidProducers = [...CARRIED_STEPS].sort().map((script) => {
    const selected = sources.find((source) => source.script === script);
    if (!selected) return { script, state: 'missing' as const };
    return {
      script,
      state: selected.origin,
      runStartedAt: selected.runStartedAt,
      ageDays: Math.round((now.getTime() - Date.parse(selected.runStartedAt)) / DAY_MS * 10) / 10,
    };
  });

  return { sources: sources.sort((a, b) => a.label.localeCompare(b.label)), seeds, paidProducers, priorBrief, excluded };
}

export interface BriefMetrics {
  schemaVersion: 1;
  siteId: string;
  runStartedAt: string;
  seo?: {
    window: { startDate: string; endDate: string; id: string };
    organicSessions?: number;
    organicKeyEventRate?: number;
    pages: Record<string, { impressions: number; clicks: number; ctr: number; position: number }>;
  };
  indexation?: { checkedAt: string; indexed: number; total: number; byIssue: Record<string, number> };
}

export interface HistoricalSeoComparison {
  priorSnapshotPath: string;
  priorWindow: { startDate: string; endDate: string };
  currentWindow: { startDate: string; endDate: string };
  overlapDays: number;
  organicSessions?: { prior: number; current: number; delta: number };
  organicKeyEventRate?: { prior: number; current: number; delta: number };
}

/** Compare saved SEO snapshots even when no earlier intelligence brief exists. */
export function compareHistoricalSeoSnapshots(siteDir: string, current: BriefMetrics): HistoricalSeoComparison | undefined {
  if (!current.seo) return undefined;
  const folder = join(siteDir, 'seo-snapshots');
  if (!existsSync(folder)) return undefined;
  const prior = readdirSync(folder)
    .filter((name) => name.endsWith('.json') && name !== 'latest.json')
    .map((name) => ({ path: join(folder, name), data: readJson(join(folder, name)) }))
    .filter((item) => item.data?.meta?.window?.endDate < current.seo!.window.endDate)
    .sort((a, b) => b.data!.meta.window.endDate.localeCompare(a.data!.meta.window.endDate))[0];
  const previous = prior?.data;
  const priorWindow = previous?.meta?.window;
  if (!prior || !previous || !priorWindow?.startDate || !priorWindow?.endDate) return undefined;
  const currentWindow = current.seo.window;
  const overlapStart = Math.max(Date.parse(priorWindow.startDate), Date.parse(currentWindow.startDate));
  const overlapEnd = Math.min(Date.parse(priorWindow.endDate), Date.parse(currentWindow.endDate));
  const overlapDays = overlapEnd >= overlapStart ? Math.round((overlapEnd - overlapStart) / DAY_MS) + 1 : 0;
  const measure = (earlier: unknown, later: unknown): { prior: number; current: number; delta: number } | undefined =>
    typeof earlier === 'number' && Number.isFinite(earlier) && typeof later === 'number' && Number.isFinite(later)
      ? { prior: earlier, current: later, delta: later - earlier }
      : undefined;
  return {
    priorSnapshotPath: prior.path,
    priorWindow: { startDate: priorWindow.startDate, endDate: priorWindow.endDate },
    currentWindow: { startDate: currentWindow.startDate, endDate: currentWindow.endDate },
    overlapDays,
    organicSessions: measure(previous.organicTotals?.sessions, current.seo.organicSessions),
    organicKeyEventRate: measure(previous.organicTotals?.keyEventRate, current.seo.organicKeyEventRate),
  };
}

function latestDatedJson(dir: string): Record<string, any> | null {
  if (!existsSync(dir)) return null;
  const paths = readdirSync(dir)
    .filter((name) => name.endsWith('.json') && name !== 'latest.json')
    .map((name) => join(dir, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return paths.length ? readJson(paths[0]) : null;
}

export function buildBriefMetrics(runDir: string, siteDir: string, siteId: string): BriefMetrics {
  const runStarted = runStartedAt(runDir);
  const metrics: BriefMetrics = { schemaVersion: 1, siteId, runStartedAt: runStarted };
  const seo = readJson(join(siteDir, 'seo-snapshots/latest.json'));
  if (seo && seo.meta?.generatedAt >= runStarted && seo.meta.window) {
    metrics.seo = {
      window: seo.meta.window,
      organicSessions: seo.organicTotals?.sessions,
      organicKeyEventRate: seo.organicTotals?.keyEventRate,
      pages: Object.fromEntries((seo.pages || [])
        .filter((page: any) => page.gsc && page.page?.id)
        .map((page: any) => [page.page.id, {
          impressions: page.gsc.impressions,
          clicks: page.gsc.clicks,
          ctr: page.gsc.ctr,
          position: page.gsc.position,
        }])),
    };
  }
  const indexation = latestDatedJson(join(siteDir, 'indexation-snapshots'));
  if (indexation && indexation.checkedAt >= runStarted && indexation.summary) {
    metrics.indexation = {
      checkedAt: indexation.checkedAt,
      indexed: indexation.summary.indexed,
      total: indexation.summary.total,
      byIssue: Object.fromEntries(Object.entries(indexation.summary.byIssue || {})
        .map(([key, rows]) => [key, Array.isArray(rows) ? rows.length : 0])),
    };
  }
  return metrics;
}

export interface BriefComparison {
  state: 'baseline' | 'no-new-data' | 'compared';
  priorRun?: string;
  seoWindows?: {
    prior: { startDate: string; endDate: string };
    current: { startDate: string; endDate: string };
    overlapDays: number;
  };
  notes: string[];
  changes: Array<{ metric: string; before: number; after: number; delta: number; unit: string }>;
}

export function compareBriefMetrics(current: BriefMetrics, prior?: BriefMetrics, priorRun?: string): BriefComparison {
  if (!prior) return { state: 'baseline', notes: ['No prior brief metrics; this run establishes the baseline.'], changes: [] };
  const changes: BriefComparison['changes'] = [];
  const notes: string[] = [];
  let seoWindows: BriefComparison['seoWindows'];
  const add = (metric: string, before: number | undefined, after: number | undefined, unit: string): void => {
    if (before == null || after == null) return;
    changes.push({ metric, before, after, delta: after - before, unit });
  };
  if (current.seo && prior.seo && current.seo.window.endDate !== prior.seo.window.endDate) {
    const c = current.seo.window;
    const p = prior.seo.window;
    const overlapStart = Math.max(Date.parse(p.startDate), Date.parse(c.startDate));
    const overlapEnd = Math.min(Date.parse(p.endDate), Date.parse(c.endDate));
    seoWindows = {
      prior: { startDate: p.startDate, endDate: p.endDate },
      current: { startDate: c.startDate, endDate: c.endDate },
      overlapDays: overlapEnd >= overlapStart ? Math.round((overlapEnd - overlapStart) / DAY_MS) + 1 : 0,
    };
    notes.push(`SEO windows: ${p.startDate}–${p.endDate} versus ${c.startDate}–${c.endDate}.`);
    if (c.startDate <= p.endDate) notes.push('SEO windows overlap; changes are directional and do not measure a clean before/after effect.');
    add('Organic sessions', prior.seo.organicSessions, current.seo.organicSessions, 'sessions');
    add('Organic key-event session rate', prior.seo.organicKeyEventRate, current.seo.organicKeyEventRate, 'fraction');
    const slugs = Object.keys(current.seo.pages)
      .filter((slug) => prior.seo?.pages[slug])
      .sort((a, b) => current.seo!.pages[b].impressions - current.seo!.pages[a].impressions)
      .slice(0, 15);
    for (const slug of slugs) {
      const old = prior.seo.pages[slug];
      const next = current.seo.pages[slug];
      add(`${slug}: impressions`, old.impressions, next.impressions, 'impressions');
      add(`${slug}: clicks`, old.clicks, next.clicks, 'clicks');
      add(`${slug}: CTR`, old.ctr, next.ctr, 'fraction');
    }
  } else {
    notes.push('SEO comparison unavailable: data window has not advanced or one run lacks an SEO snapshot.');
  }
  if (current.indexation && prior.indexation && current.indexation.checkedAt.slice(0, 10) !== prior.indexation.checkedAt.slice(0, 10)) {
    add('Indexed posts', prior.indexation.indexed, current.indexation.indexed, 'posts');
    add('Published posts inspected', prior.indexation.total, current.indexation.total, 'posts');
    notes.push('Indexation counts are status changes; redirects may be intentional canonical consolidations.');
  }
  return { state: changes.length ? 'compared' : 'no-new-data', priorRun, seoWindows, notes, changes };
}

export function writeBriefMetrics(path: string, metrics: BriefMetrics): void {
  writeFileSync(path, `${JSON.stringify(metrics, null, 2)}\n`);
}

export function readBriefMetrics(path: string): BriefMetrics | undefined {
  return readJson(path) as unknown as BriefMetrics | undefined;
}
