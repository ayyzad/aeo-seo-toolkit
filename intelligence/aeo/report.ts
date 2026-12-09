import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { accuracyIsGood } from './accuracy.js';
import type { Attribution } from './citations.js';
import { citationTargetsFromSnapshot } from './citation-targets.js';
import { untrackedRecommended } from './recommend.js';
import type {
  AccuracyScore,
  AeoSegmentMetrics,
  BrandAxis,
  ClaimCode,
  GapClass,
  PromptIntent,
  PromptJourney,
  PromptWords,
  SegmentRate,
} from './types.js';

export interface ProviderResult {
  mentionsOwn: boolean;
  competitorsMentioned: string[];
  sourcesCited: string[];
  /** Hostnames of cited sources (resolved for redirect URLs). */
  citedDomains?: string[];
  /** Answer spans and the sources the engine attached to them (archive only). */
  attributions?: Attribution[];
  responseText: string;
  citesOwnDomain: boolean;
  accuracy: AccuracyScore;
  /**
   * Brands the answer presents as a good choice, in order (classifier output,
   * tracked names canonicalized). Undefined = not classified.
   */
  recommended?: string[];
  /** Same-name companies the answer described instead of us. */
  confusedWith?: string[];
  /** Cited one of our retired domains (e.g. an old domain you migrated away from). Never counts as an own citation. */
  citesLegacyDomain?: boolean;
}

export type EngineStatus = 'ok' | 'failed' | 'skipped' | 'absent';

export interface ScanResult {
  promptId: string;
  question: string;
  /** Cluster ID (legacy field name contentType). */
  contentType: string;
  clusterId: string;
  brandAxis: BrandAxis;
  intent: PromptIntent;
  journey: PromptJourney;
  claim: ClaimCode;
  words?: PromptWords;
  chatgpt: ProviderResult | null;
  gemini: ProviderResult | null;
  /**
   * Claude with web search. Scored separately (like AI Overviews) so the
   * ChatGPT|Gemini baseline keeps trending; never folded into `mentionsOwn`.
   */
  claude?: ProviderResult | null;
  /**
   * Google AI Overview. Null when the engine was skipped, failed, or Google
   * served no overview (`engineStatus.aio === 'absent'`). Scored separately
   * from chat engines — do not fold into `mentionsOwn`.
   */
  aiOverview?: ProviderResult | null;
  citationGap: 'high' | 'medium' | 'low';
  sentiment: 'positive' | 'negative' | 'neutral' | 'absent';
  /** Aggregated across chat engines (ChatGPT + Gemini), not AI Overviews. */
  mentionsOwn: boolean;
  citesOwnDomain: boolean;
  accuracy: AccuracyScore;
  gapClass: GapClass;
  /**
   * A chat engine (ChatGPT|Gemini) recommended us, not just named us.
   * Undefined when neither answer was classified.
   */
  recommendedOwn?: boolean;
  /** False when no engine produced an answer — excluded from every rate and from gap analysis. */
  scored?: boolean;
  engineStatus?: Partial<Record<'chatgpt' | 'gemini' | 'claude' | 'aio', EngineStatus>>;
}

/** Recommendation metrics over classified answers. Chat = ChatGPT + Gemini (the baseline engines). */
export interface RecommendationMetrics {
  /** Chat answers with a classified `recommended` list. */
  classifiedAnswers: number;
  /** Prompts where a chat engine recommended us ÷ prompts with a classified chat answer. */
  promptRate: number | null;
  /** Chat answers where we were the first pick. */
  firstPlace: number;
  /** Per engine: answers recommending us ÷ classified answers. */
  byEngine: { chatgpt: number | null; gemini: number | null; claude: number | null };
  /** Each brand's picks ÷ all picks across classified chat answers. */
  shareOfVoice: Record<string, number>;
}

export interface ScanSnapshot {
  scannedAt: string;
  panelId?: string;
  /** 'full' = whole panel; 'partial' = --cluster or otherwise filtered. Trends only compare like with like. */
  scope?: 'full' | 'partial';
  clusterFilter?: string;
  /** Sorted prompt IDs scanned — the comparability key for trend lines. */
  promptIds?: string[];
  /** Own brand name used for share-of-voice rows. */
  brandName?: string;
  /** Prompts attempted (the panel). */
  totalQueries: number;
  /** Prompts with at least one engine answer — the denominator for every rate. */
  scoredQueries?: number;
  engineErrors?: { chatgpt: number; gemini: number; claude?: number; aio?: number };
  failedPrompts?: string[];
  ownVisibility: number;
  /** null when that engine produced no answers (not 0%). */
  ownVisibilityByLlm: {
    chatgpt: number | null;
    gemini: number | null;
    /** Among prompts where Google actually served an AI Overview. */
    aio?: number | null;
    /** Claude with web search, scored separately. null when it did not run. */
    claude?: number | null;
  };
  /** Prompts Claude answered (its denominator). */
  claudeAnswered?: number;
  claudeOwnDomainCitationRate?: number | null;
  /** Recommended (not merely named). Absent when no answer was classified. */
  recommendation?: RecommendationMetrics;
  /** Brands recommended in 2+ answers (any engine) that the brand map does not track. */
  untrackedCompetitors?: Array<{ name: string; answers: number }>;
  /** Prompts where an AI Overview was present (the AIO citation denominator). */
  aioPresent?: number;
  /** Among present AI Overviews, own-domain was in the reference list. */
  aioOwnDomainCitationRate?: number | null;
  /** Segmented rates — do not blend branded with category. */
  segments: AeoSegmentMetrics;
  sentiment: {
    positive: number;
    negative: number;
    neutral: number;
    absent: number;
  };
  shareOfVoice: Record<string, number>;
  topSources: Array<{ domain: string; count: number }>;
  citedSourceContent: Record<string, string>;
  results: ScanResult[];
}

// ── History ────────────────────────────────────────────────────────────

function historyPath(siteId: string): string {
  return resolve(getSiteDir(siteId), 'aeo-history.json');
}

function loadHistory(siteId: string): ScanSnapshot[] {
  const p = historyPath(siteId);
  if (!existsSync(p)) return [];
  return JSON.parse(readFileSync(p, 'utf-8'));
}

export function loadAeoHistory(siteId: string): ScanSnapshot[] {
  return loadHistory(siteId);
}

/** Drop the bulky per-result text so history stays a metrics file (~80% smaller). */
export function slimSnapshot(snapshot: ScanSnapshot): ScanSnapshot {
  return {
    ...snapshot,
    citedSourceContent: {},
    results: snapshot.results.map((r) => ({
      ...r,
      chatgpt: r.chatgpt ? { ...r.chatgpt, responseText: '', attributions: undefined } : null,
      gemini: r.gemini ? { ...r.gemini, responseText: '', attributions: undefined } : null,
      aiOverview: r.aiOverview ? { ...r.aiOverview, responseText: '', attributions: undefined } : r.aiOverview,
      claude: r.claude ? { ...r.claude, responseText: '', attributions: undefined } : r.claude,
    })),
  };
}

export function appendToHistory(siteId: string, snapshot: ScanSnapshot): void {
  const history = loadHistory(siteId);
  history.push(slimSnapshot(snapshot));
  writeFileSync(historyPath(siteId), JSON.stringify(history, null, 2) + '\n');
}

/** Full scan (answer text + attributions) as its own file, for offline analysis. */
export function writeScanArchive(siteId: string, snapshot: ScanSnapshot): string {
  const dir = resolve(getSiteDir(siteId), 'aeo-scans');
  mkdirSync(dir, { recursive: true });
  const stamp = snapshot.scannedAt.replace(/[:.]/g, '-');
  const p = resolve(dir, `${stamp}-${snapshot.scope ?? 'full'}${snapshot.clusterFilter ? `-${snapshot.clusterFilter}` : ''}.json`);
  writeFileSync(p, JSON.stringify({ ...snapshot, citedSourceContent: {} }, null, 2) + '\n');
  return p;
}

export function getLastSnapshot(siteId: string): ScanSnapshot | null {
  const history = loadHistory(siteId);
  return history.length > 0 ? history[history.length - 1] : null;
}

/** Prompt-set identity used for like-for-like trend comparison. */
export function snapshotKey(s: Pick<ScanSnapshot, 'panelId' | 'promptIds' | 'totalQueries'>): string {
  const ids = s.promptIds && s.promptIds.length ? [...s.promptIds].sort().join(',') : `n=${s.totalQueries}`;
  return `${s.panelId ?? 'legacy'}|${ids}`;
}

/**
 * Most recent earlier snapshot that scanned the same panel and prompt set.
 * A --cluster (partial) run is only ever compared with an identical partial run,
 * never with the full panel — that comparison once produced a bogus "-15.6pp".
 * Legacy snapshots without promptIds fall back to prompt count.
 */
export function findComparableSnapshot(history: ScanSnapshot[], current: ScanSnapshot): ScanSnapshot | null {
  const key = snapshotKey(current);
  for (let i = history.length - 1; i >= 0; i--) {
    const prev = history[i];
    if (prev === current || prev.scannedAt === current.scannedAt) continue;
    if (snapshotKey(prev) === key) return prev;
  }
  return null;
}

export function getComparableSnapshot(siteId: string, current: ScanSnapshot): ScanSnapshot | null {
  return findComparableSnapshot(loadHistory(siteId), current);
}

/**
 * Latest full-panel scan. Snapshots written before `scope` existed count as
 * full when they cover ≥80% of the panel — the current panel size when the
 * caller knows it (`opts.panelSize`), else the largest scan sharing the newest
 * snapshot's panelId. Passing panelSize matters: a pre-freeze 67-prompt scan
 * would otherwise make every 45-prompt scan of the frozen panel look partial.
 */
export function findLastFullSnapshot<T extends Pick<ScanSnapshot, 'totalQueries' | 'scope' | 'panelId'>>(
  history: T[],
  opts: { panelSize?: number } = {},
): T | null {
  if (!history.length) return null;
  const panel = history[history.length - 1].panelId ?? null;
  const pool = history.filter((s) => (s.panelId ?? null) === panel);
  const maxN = pool.reduce((m, s) => Math.max(m, s.totalQueries), 0);
  const threshold = Math.ceil((opts.panelSize ?? maxN) * 0.8);
  for (let i = pool.length - 1; i >= 0; i--) {
    const s = pool[i];
    if (s.scope === 'partial') continue;
    if (s.scope === 'full' || s.totalQueries >= threshold) return s;
  }
  return null;
}

// ── Segment metrics ────────────────────────────────────────────────────

function emptySegment(): SegmentRate {
  return { n: 0, mentionRate: 0 };
}

export function isScored(r: Pick<ScanResult, 'scored'>): boolean {
  return r.scored !== false;
}

function rateFor(
  results: ScanResult[],
  pred: (r: ScanResult) => boolean,
): SegmentRate {
  const subset = results.filter((r) => isScored(r) && pred(r));
  const n = subset.length;
  if (n === 0) return emptySegment();
  const mentions = subset.filter((r) => r.mentionsOwn).length;
  const mentioned = subset.filter((r) => r.mentionsOwn);
  const goodAcc = mentioned.filter((r) => accuracyIsGood(r.accuracy)).length;
  const cites = subset.filter((r) => r.citesOwnDomain).length;
  const classified = subset.filter((r) => r.recommendedOwn !== undefined);
  return {
    n,
    mentionRate: mentions / n,
    accuracyRate: mentioned.length > 0 ? goodAcc / mentioned.length : undefined,
    citationRate: cites / n,
    ...(classified.length > 0
      ? { recommendedRate: classified.filter((r) => r.recommendedOwn).length / classified.length }
      : {}),
  };
}

export function buildSegmentMetrics(results: ScanResult[]): AeoSegmentMetrics {
  const gapClassCounts: Record<GapClass, number> = {
    win: 0,
    partial: 0,
    entity: 0,
    'list-miss': 0,
    'wrong-frame': 0,
    'cite-gap': 0,
    'competitor-owned': 0,
  };
  const scored = results.filter(isScored);
  for (const r of scored) {
    gapClassCounts[r.gapClass] = (gapClassCounts[r.gapClass] ?? 0) + 1;
  }

  const claims = [...new Set(scored.map((r) => r.claim).filter(Boolean))];
  const byClaim: Record<string, SegmentRate> = {};
  for (const claim of claims) {
    byClaim[claim] = rateFor(results, (r) => r.claim === claim);
  }

  const ownDomainCitationRate =
    scored.length > 0 ? scored.filter((r) => r.citesOwnDomain).length / scored.length : 0;

  const tagged = scored.some((r) => r.words === 'category' || r.words === 'buyer');

  return {
    branded: rateFor(results, (r) => r.brandAxis === 'branded'),
    unbranded: rateFor(results, (r) => r.brandAxis === 'unbranded'),
    competitorSeeded: rateFor(results, (r) => r.brandAxis === 'competitor-seeded'),
    byClaim,
    ...(tagged
      ? {
          byWords: {
            category: rateFor(results, (r) => r.words === 'category'),
            buyer: rateFor(results, (r) => r.words === 'buyer'),
          },
        }
      : {}),
    ownDomainCitationRate,
    gapClassCounts,
  };
}

// ── Recommendations ────────────────────────────────────────────────────

/** Recommended-not-mentioned metrics. Undefined when no answer was classified. */
export function buildRecommendationMetrics(results: ScanResult[], ownName: string): RecommendationMetrics | undefined {
  const scored = results.filter(isScored);
  const own = ownName.toLowerCase();
  const isOwn = (name: string) => name.toLowerCase() === own;
  const engineRate = (pick: (r: ScanResult) => ProviderResult | null | undefined): number | null => {
    const lists = scored.map(pick).filter((p): p is ProviderResult => !!p && p.recommended !== undefined);
    if (lists.length === 0) return null;
    return lists.filter((p) => p.recommended!.some(isOwn)).length / lists.length;
  };

  const chatAnswers = scored.flatMap((r) => [r.chatgpt, r.gemini]).filter(
    (p): p is ProviderResult => !!p && p.recommended !== undefined,
  );
  const claudeRate = engineRate((r) => r.claude);
  if (chatAnswers.length === 0 && claudeRate === null) return undefined;

  const picks: Record<string, number> = {};
  let totalPicks = 0;
  let firstPlace = 0;
  for (const p of chatAnswers) {
    const list = p.recommended!;
    if (list.length > 0 && isOwn(list[0])) firstPlace++;
    for (const name of list) {
      picks[name] = (picks[name] ?? 0) + 1;
      totalPicks++;
    }
  }
  const shareOfVoice: Record<string, number> = {};
  for (const [name, count] of Object.entries(picks)) shareOfVoice[name] = count / totalPicks;

  const classifiedPrompts = scored.filter((r) => r.recommendedOwn !== undefined);
  return {
    classifiedAnswers: chatAnswers.length,
    promptRate: classifiedPrompts.length > 0
      ? classifiedPrompts.filter((r) => r.recommendedOwn).length / classifiedPrompts.length
      : null,
    firstPlace,
    byEngine: { chatgpt: engineRate((r) => r.chatgpt), gemini: engineRate((r) => r.gemini), claude: claudeRate },
    shareOfVoice,
  };
}

// ── Snapshot Building ──────────────────────────────────────────────────

export function buildSnapshot(
  results: ScanResult[],
  opts: {
    panelId?: string;
    scope?: 'full' | 'partial';
    clusterFilter?: string;
    brandName?: string;
    engineErrors?: { chatgpt: number; gemini: number; claude?: number; aio?: number };
    /** Every name in the brand map (own + competitors), for the untracked-competitor list. */
    trackedBrands?: string[];
  } = {},
): ScanSnapshot {
  const total = results.length;
  const scored = results.filter(isScored);
  const ownName = opts.brandName ?? 'Our brand';

  const mentionedByAny = scored.filter((r) => r.mentionsOwn).length;
  const mentionedByChatgpt = scored.filter((r) => r.chatgpt?.mentionsOwn).length;
  const mentionedByGemini = scored.filter((r) => r.gemini?.mentionsOwn).length;
  const chatgptTotal = scored.filter((r) => r.chatgpt !== null).length;
  const geminiTotal = scored.filter((r) => r.gemini !== null).length;
  const aioPresentResults = results.filter((r) => r.aiOverview != null);
  const aioPresent = aioPresentResults.length;
  const mentionedByAio = aioPresentResults.filter((r) => r.aiOverview?.mentionsOwn).length;
  const aioCited = aioPresentResults.filter((r) => r.aiOverview?.citesOwnDomain).length;
  const claudeAnsweredResults = results.filter((r) => r.claude != null);
  const claudeAnswered = claudeAnsweredResults.length;

  const sentiment = { positive: 0, negative: 0, neutral: 0, absent: 0 };
  for (const r of scored) {
    sentiment[r.sentiment]++;
  }

  const brandCounts: Record<string, number> = {};
  for (const r of scored) {
    const allBrands = [
      ...(r.chatgpt?.competitorsMentioned ?? []),
      ...(r.gemini?.competitorsMentioned ?? []),
    ];
    const unique = [...new Set(allBrands)];
    for (const brand of unique) {
      brandCounts[brand] = (brandCounts[brand] ?? 0) + 1;
    }
    if (r.mentionsOwn) {
      brandCounts[ownName] = (brandCounts[ownName] ?? 0) + 1;
    }
  }
  const totalMentions = Object.values(brandCounts).reduce((a, b) => a + b, 0);
  const shareOfVoice: Record<string, number> = {};
  for (const [brand, count] of Object.entries(brandCounts)) {
    shareOfVoice[brand] = totalMentions > 0 ? count / totalMentions : 0;
  }

  // One count per (prompt, engine, domain): resolved domains when the engine
  // provided them, hostnames of the cited URLs otherwise.
  const domainCounts: Record<string, number> = {};
  for (const r of scored) {
    for (const pr of [r.chatgpt, r.gemini]) {
      if (!pr) continue;
      const domains = new Set<string>(pr.citedDomains ?? []);
      if (domains.size === 0) {
        for (const url of pr.sourcesCited ?? []) {
          try {
            domains.add(new URL(url).hostname.replace(/^www\./, '').toLowerCase());
          } catch {
            /* skip */
          }
        }
      }
      for (const d of domains) domainCounts[d] = (domainCounts[d] ?? 0) + 1;
    }
  }
  const topSources = Object.entries(domainCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([domain, count]) => ({ domain, count }));

  return {
    scannedAt: new Date().toISOString(),
    panelId: opts.panelId,
    brandName: ownName,
    totalQueries: total,
    scoredQueries: scored.length,
    engineErrors: opts.engineErrors,
    failedPrompts: results.filter((r) => !isScored(r)).map((r) => r.promptId),
    ownVisibility: scored.length > 0 ? mentionedByAny / scored.length : 0,
    ownVisibilityByLlm: {
      chatgpt: chatgptTotal > 0 ? mentionedByChatgpt / chatgptTotal : null,
      gemini: geminiTotal > 0 ? mentionedByGemini / geminiTotal : null,
      aio: aioPresent > 0 ? mentionedByAio / aioPresent : null,
      claude: claudeAnswered > 0 ? claudeAnsweredResults.filter((r) => r.claude?.mentionsOwn).length / claudeAnswered : null,
    },
    aioPresent,
    aioOwnDomainCitationRate: aioPresent > 0 ? aioCited / aioPresent : null,
    ...(claudeAnswered > 0
      ? {
          claudeAnswered,
          claudeOwnDomainCitationRate: claudeAnsweredResults.filter((r) => r.claude?.citesOwnDomain).length / claudeAnswered,
        }
      : {}),
    segments: buildSegmentMetrics(results),
    sentiment,
    shareOfVoice,
    topSources,
    citedSourceContent: {},
    scope: opts.scope ?? 'full',
    ...(opts.clusterFilter ? { clusterFilter: opts.clusterFilter } : {}),
    promptIds: results.map((r) => r.promptId).sort(),
    ...recommendationFields(results, ownName, opts.trackedBrands),
    results,
  };
}

function recommendationFields(
  results: ScanResult[],
  ownName: string,
  trackedBrands: string[] | undefined,
): Pick<ScanSnapshot, 'recommendation' | 'untrackedCompetitors'> {
  const recommendation = buildRecommendationMetrics(results, ownName);
  if (!recommendation) return {};
  const lists = results
    .filter(isScored)
    .flatMap((r) => [r.chatgpt, r.gemini, r.claude, r.aiOverview])
    .map((p) => p?.recommended);
  return {
    recommendation,
    untrackedCompetitors: untrackedRecommended(lists, [ownName, ...(trackedBrands ?? [])]),
  };
}

// ── Markdown Report ────────────────────────────────────────────────────

export function generateMarkdownReport(
  siteId: string,
  snapshot: ScanSnapshot,
  previous: ScanSnapshot | null,
  /** Most recent scan of any shape — named when it is NOT comparable so the gap is explicit. */
  lastAny: ScanSnapshot | null = null,
): string {
  const ownName = snapshot.brandName ?? getSite(siteId).displayName;
  const pct = (n: number | null | undefined) => (n == null ? 'n/a' : `${(n * 100).toFixed(1)}%`);
  const date = snapshot.scannedAt.split('T')[0];
  const seg = snapshot.segments;
  const scoredN = snapshot.scoredQueries ?? snapshot.totalQueries;

  let md = `# AEO Monitor Report — ${date}\n\n`;
  if (snapshot.panelId) {
    md += `_Panel: \`${snapshot.panelId}\`_\n\n`;
  }

  md += `## Summary\n\n`;
  md += `| Metric | Value |\n|--------|-------|\n`;
  md += `| Queries scanned | ${snapshot.totalQueries}${scoredN !== snapshot.totalQueries ? ` (${scoredN} scored — ${snapshot.totalQueries - scoredN} with no engine answer)` : ''} |\n`;
  if (snapshot.engineErrors) {
    md += `| Engine failures | ChatGPT ${snapshot.engineErrors.chatgpt} · Gemini ${snapshot.engineErrors.gemini}${snapshot.engineErrors.aio != null ? ` · AI Overview ${snapshot.engineErrors.aio}` : ''} |\n`;
  }
  md += `| Scope | ${
    snapshot.scope === 'partial'
      ? `partial${snapshot.clusterFilter ? ` (cluster: ${snapshot.clusterFilter})` : ''} — not comparable to full-panel scans`
      : snapshot.scope === 'full'
        ? 'full panel'
        : 'unknown (scan predates scope tagging)'
  } |\n`;
  md += `| Overall ${ownName} mention | ${pct(snapshot.ownVisibility)} |\n`;
  md += `| ChatGPT mention | ${pct(snapshot.ownVisibilityByLlm.chatgpt)} |\n`;
  md += `| Gemini mention | ${pct(snapshot.ownVisibilityByLlm.gemini)} |\n`;
  md += `| AI Overview mention | ${pct(snapshot.ownVisibilityByLlm.aio ?? null)} |\n`;
  if (snapshot.aioPresent != null) {
    md += `| AI Overviews present | ${snapshot.aioPresent}/${snapshot.totalQueries} |\n`;
  }
  if (snapshot.aioOwnDomainCitationRate != null) {
    md += `| AI Overview own-domain cite | ${pct(snapshot.aioOwnDomainCitationRate)} |\n`;
  }
  md += `| Own-domain citation | ${pct(seg.ownDomainCitationRate)} |\n`;
  if (snapshot.claudeAnswered) {
    md += `| Claude mention (scored separately) | ${pct(snapshot.ownVisibilityByLlm.claude ?? null)} (${snapshot.claudeAnswered} answered) |\n`;
  }
  const rec = snapshot.recommendation;
  if (rec) {
    md += `| ${ownName} recommended (ChatGPT|Gemini) | ${pct(rec.promptRate)} of prompts · first pick in ${rec.firstPlace}/${rec.classifiedAnswers} answers |\n`;
  }

  if (previous) {
    const delta = snapshot.ownVisibility - previous.ownVisibility;
    const sign = delta >= 0 ? '+' : '';
    const prevDate = previous.scannedAt.split('T')[0];
    md += `| Trend vs ${prevDate} | ${sign}${(delta * 100).toFixed(1)}pp overall mention (same prompt set, n=${previous.totalQueries}) |\n`;
  } else if (lastAny && lastAny.scannedAt !== snapshot.scannedAt) {
    md += `| Trend | n/a — last scan ${lastAny.scannedAt.split('T')[0]} (n=${lastAny.totalQueries}) is a different prompt set |\n`;
  }
  md += `\n`;

  md += `## Segmented visibility (do not blend)\n\n`;
  md += `| Segment | n | Mention rate | Recommended | Accuracy (when mentioned) | Own-domain cite |\n`;
  md += `|---------|---|--------------|-------------|---------------------------|-----------------|\n`;
  const row = (label: string, s: SegmentRate) => {
    if (s.n === 0) {
      md += `| ${label} | 0 | — | — | — | — |\n`;
      return;
    }
    const acc =
      s.accuracyRate != null ? pct(s.accuracyRate) : '—';
    const cite = s.citationRate != null ? pct(s.citationRate) : '—';
    const recd = s.recommendedRate != null ? pct(s.recommendedRate) : '—';
    md += `| ${label} | ${s.n} | ${pct(s.mentionRate)} | ${recd} | ${acc} | ${cite} |\n`;
  };
  row('Branded', seg.branded);
  row('Unbranded (category)', seg.unbranded);
  row('Competitor-seeded', seg.competitorSeeded);
  md += `\n`;

  if (seg.byWords) {
    md += `### Category words vs buyer words\n\n`;
    md += `Category words use the category's own product terms; buyer words describe the problem without them. Brands that win the first often vanish in the second — read the two rows side by side, never blended.\n\n`;
    md += `| Words | n | Mention rate | Recommended | Own-domain cite |\n|-------|---|--------------|-------------|-----------------|\n`;
    for (const [label, s] of [['Category words', seg.byWords.category], ['Buyer words', seg.byWords.buyer]] as const) {
      md += s.n === 0
        ? `| ${label} | 0 | — | — | — |\n`
        : `| ${label} | ${s.n} | ${pct(s.mentionRate)} | ${s.recommendedRate != null ? pct(s.recommendedRate) : '—'} | ${pct(s.citationRate ?? null)} |\n`;
    }
    md += `\n`;
  }

  md += `### By claim\n\n`;
  md += `| Claim | n | Mention rate |\n|-------|---|--------------|\n`;
  const claimRows = Object.entries(seg.byClaim).sort((a, b) => b[1].n - a[1].n);
  for (const [claim, s] of claimRows) {
    md += `| ${claim} | ${s.n} | ${pct(s.mentionRate)} |\n`;
  }
  md += `\n`;

  md += `### Gap classes\n\n`;
  md += `| Class | Count |\n|-------|-------|\n`;
  for (const [k, v] of Object.entries(seg.gapClassCounts).sort((a, b) => b[1] - a[1])) {
    if (v > 0) md += `| ${k} | ${v} |\n`;
  }
  md += `\n`;

  // The highest-leverage classes: we are in the answer but misdescribed,
  // thinly described, or never linked. These never produced actions before.
  const notWinning = snapshot.results.filter((r) => isScored(r) && r.mentionsOwn && r.gapClass !== 'win');
  if (notWinning.length > 0) {
    md += `## Mentioned but not winning (${notWinning.length})\n\n`;
    md += `| Prompt | Class | Accuracy | Cited domains | What the engine said |\n|--------|-------|----------|---------------|----------------------|\n`;
    for (const r of notWinning) {
      const domains = [...new Set([...(r.chatgpt?.citedDomains ?? []), ...(r.gemini?.citedDomains ?? [])])].slice(0, 5).join(', ') || '—';
      const spans = [...(r.chatgpt?.attributions ?? []), ...(r.gemini?.attributions ?? [])]
        .map((a) => a.text)
        .find((t) => t.toLowerCase().includes(ownName.toLowerCase()));
      const quote = (spans ?? '').replace(/\|/g, '\\|').slice(0, 160);
      md += `| ${r.question.replace(/\|/g, '\\|').slice(0, 90)} | ${r.gapClass} | ${r.accuracy} | ${domains} | ${quote || '—'} |\n`;
    }
    md += `\n`;
  }

  if (rec) {
    md += `## Recommended, not just mentioned\n\n`;
    md += `A mention is a name in the answer; a recommendation is the answer presenting the brand as a good choice. A classifier reads each answer; "alternatives to X" never recommends X and warnings never count. ${rec.classifiedAnswers} ChatGPT|Gemini answers classified.\n\n`;
    md += `| Engine | ${ownName} recommended (share of answers) |\n|--------|------------------|\n`;
    md += `| ChatGPT | ${pct(rec.byEngine.chatgpt)} |\n| Gemini | ${pct(rec.byEngine.gemini)} |\n| Claude (separate) | ${pct(rec.byEngine.claude)} |\n\n`;
    const picks = Object.entries(rec.shareOfVoice).sort((a, b) => b[1] - a[1]).slice(0, 15);
    if (picks.length > 0) {
      md += `### Share of recommendations (ChatGPT|Gemini)\n\n| Brand | Share of picks |\n|-------|----------------|\n`;
      for (const [brand, share] of picks) md += `| ${brand} | ${pct(share)} |\n`;
      md += `\n`;
    }
  }

  if (snapshot.untrackedCompetitors && snapshot.untrackedCompetitors.length > 0) {
    md += `## Competitors you don't track\n\n`;
    md += `Recommended in 2+ answers (any engine) but not in \`ontology/maps/brands.json\`. Add the real competitors to the map (and the knowledge base) so mention and share-of-voice count them.\n\n`;
    md += `| Brand | Answers recommending it |\n|-------|-------------------------|\n`;
    for (const c of snapshot.untrackedCompetitors) md += `| ${c.name} | ${c.answers} |\n`;
    md += `\n`;
  }

  {
    const engines = (r: ScanResult): Array<[string, ProviderResult]> => {
      const all: Array<[string, ProviderResult | null | undefined]> = [
        ['ChatGPT', r.chatgpt],
        ['Gemini', r.gemini],
        ['Claude', r.claude],
        ['AI Overview', r.aiOverview],
      ];
      return all.filter((e): e is [string, ProviderResult] => !!e[1]);
    };
    const confused = snapshot.results.flatMap((r) =>
      engines(r)
        .filter(([, p]) => (p.confusedWith?.length ?? 0) > 0)
        .map(([engine, p]) => ({ r, engine, names: p.confusedWith! })),
    );
    const legacy = snapshot.results.flatMap((r) =>
      engines(r).filter(([, p]) => p.citesLegacyDomain).map(([engine]) => ({ r, engine })),
    );
    if (confused.length > 0 || legacy.length > 0) {
      md += `## Accuracy flags\n\n`;
      if (confused.length > 0) {
        md += `### Describes a different company (same name)\n\n`;
        md += `These answers used our name for another company. Those sentences are not counted as mentions. Fix: claim the name on the directories they cite.\n\n`;
        md += `| Prompt | Engine | Took us for |\n|--------|--------|-------------|\n`;
        for (const c of confused) md += `| ${c.r.question.replace(/\|/g, '/').slice(0, 90)} | ${c.engine} | ${c.names.join(', ')} |\n`;
        md += `\n`;
      }
      if (legacy.length > 0) {
        md += `### Cites a deprecated domain of ours\n\n`;
        md += `Not counted as an own-domain citation. The retired site still feeds answers — redirect it or take it down.\n\n`;
        for (const l of legacy) md += `- ${l.r.question.replace(/\|/g, '/')} — ${l.engine}\n`;
        md += `\n`;
      }
    }
  }

  if (snapshot.failedPrompts && snapshot.failedPrompts.length > 0) {
    md += `## Not scored (no engine answered)\n\n`;
    for (const id of snapshot.failedPrompts) md += `- \`${id}\`\n`;
    md += `\n`;
  }

  md += `## Sentiment\n\n`;
  md += `| Sentiment | Count | % |\n|-----------|-------|---|\n`;
  const sentTotal = scoredN;
  for (const [key, count] of Object.entries(snapshot.sentiment)) {
    md += `| ${key} | ${count} | ${pct(sentTotal > 0 ? count / sentTotal : 0)} |\n`;
  }
  md += `\n`;

  const sovEntries = Object.entries(snapshot.shareOfVoice).sort((a, b) => b[1] - a[1]);
  if (sovEntries.length > 0) {
    md += `## Share of Voice\n\n`;
    md += `| Brand | Mentions | Share |\n|-------|----------|-------|\n`;
    for (const [brand, share] of sovEntries) {
      let mentions = 0;
      for (const r of snapshot.results) {
        if (!isScored(r)) continue;
        if (brand === ownName) {
          if (r.mentionsOwn) mentions++;
          continue;
        }
        const unique = new Set([
          ...(r.chatgpt?.competitorsMentioned ?? []),
          ...(r.gemini?.competitorsMentioned ?? []),
        ]);
        if (unique.has(brand)) mentions++;
      }
      md += `| ${brand} | ${mentions} | ${pct(share)} |\n`;
    }
    md += `\n`;
  }

  if (snapshot.topSources.length > 0) {
    md += `## Top Cited Sources\n\n`;
    md += `| Source | Citations |\n|--------|-----------|\n`;
    for (const { domain, count } of snapshot.topSources) {
      md += `| ${domain} | ${count} |\n`;
    }
    md += `\n`;
  }

  // Citation targets: where engines go instead of us on the prompts we lose.
  {
    const targets = citationTargetsFromSnapshot(snapshot, 12);
    if (targets.length > 0) {
      md += `## Citation targets (domains cited on prompts we miss)\n\n`;
      md += `Engines answered these prompts from the sources below instead of us. Earn a mention, a review, or a link there and the engine has a reason to cite us.\n\n`;
      md += `| Domain | Missed prompts citing it | Also on wins | Example prompt |\n|--------|-------------------------|--------------|----------------|\n`;
      for (const t of targets) {
        md += `| ${t.domain} | ${t.missedPrompts} | ${t.alsoOnWins} | ${t.examplePrompt.replace(/\|/g, '/')} |\n`;
      }
      md += `\n`;
    }
  }

  md += `## Per-LLM Comparison\n\n`;
  md += `| Metric | ChatGPT | Gemini | Claude | AI Overview |\n|--------|---------|--------|--------|-------------|\n`;
  md += `| ${ownName} mentioned | ${pct(snapshot.ownVisibilityByLlm.chatgpt)} | ${pct(snapshot.ownVisibilityByLlm.gemini)} | ${pct(snapshot.ownVisibilityByLlm.claude ?? null)} | ${pct(snapshot.ownVisibilityByLlm.aio ?? null)} |\n`;

  const chatgptBrands: Record<string, number> = {};
  const geminiBrands: Record<string, number> = {};
  const claudeBrands: Record<string, number> = {};
  for (const r of snapshot.results) {
    for (const b of r.chatgpt?.competitorsMentioned ?? []) {
      chatgptBrands[b] = (chatgptBrands[b] ?? 0) + 1;
    }
    for (const b of r.gemini?.competitorsMentioned ?? []) {
      geminiBrands[b] = (geminiBrands[b] ?? 0) + 1;
    }
    for (const b of r.claude?.competitorsMentioned ?? []) {
      claudeBrands[b] = (claudeBrands[b] ?? 0) + 1;
    }
  }
  const topChatgpt =
    Object.entries(chatgptBrands)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([b]) => b)
      .join(', ') || 'none';
  const topGemini =
    Object.entries(geminiBrands)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([b]) => b)
      .join(', ') || 'none';
  const topClaude =
    Object.entries(claudeBrands)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([b]) => b)
      .join(', ') || (snapshot.claudeAnswered ? 'none' : '—');
  md += `| Top competitors | ${topChatgpt} | ${topGemini} | ${topClaude} | — |\n\n`;
  if (snapshot.claudeAnswered) {
    md += `Claude is scored separately, like AI Overviews: the overall mention rate stays ChatGPT|Gemini so the Sep 2026 baseline still trends.\n\n`;
  }

  {
    const aioRows = snapshot.results.filter((r) => isScored(r) && r.aiOverview);
    const aioAbsent = snapshot.results.filter((r) => r.engineStatus?.aio === 'absent').length;
    if (aioRows.length > 0 || aioAbsent > 0) {
      md += `## Google AI Overviews\n\n`;
      md += `Scored separately from chat engines. \`present: false\` is not a miss — Google did not show an overview. Mention rate and own-domain citation use only the overviews that fired.\n\n`;
      md += `| Present | Mentioned | Own-domain cited |\n|---------|-----------|------------------|\n`;
      md += `| ${snapshot.aioPresent ?? aioRows.length} | ${pct(snapshot.ownVisibilityByLlm.aio ?? null)} | ${pct(snapshot.aioOwnDomainCitationRate ?? null)} |\n\n`;
      const aioUncited = aioRows.filter((r) => !r.aiOverview?.citesOwnDomain);
      if (aioUncited.length > 0) {
        md += `### Overviews that did not cite us\n\n`;
        for (const r of aioUncited) {
          const domains = (r.aiOverview?.citedDomains ?? []).slice(0, 6).join(', ') || '—';
          md += `- ${r.question.replace(/\|/g, '/')} — cited: ${domains}\n`;
        }
        md += `\n`;
      }
    }
  }

  md += `## Query Details\n\n`;
  for (const r of snapshot.results) {
    const gap = r.citationGap.toUpperCase();
    const status = r.engineStatus;
    const engineCell = (pr: ProviderResult | null, st?: EngineStatus) =>
      pr ? (pr.mentionsOwn ? 'yes' : 'no') : st === 'failed' ? 'failed' : st === 'absent' ? 'no-overview' : 'n/a';
    const ownChatgpt = engineCell(r.chatgpt, status?.chatgpt);
    const ownGemini = engineCell(r.gemini, status?.gemini);
    const ownAio = engineCell(r.aiOverview ?? null, status?.aio);
    const ownClaude = engineCell(r.claude ?? null, status?.claude);
    const competitors = [
      ...new Set([
        ...(r.chatgpt?.competitorsMentioned ?? []),
        ...(r.gemini?.competitorsMentioned ?? []),
      ]),
    ].join(', ') || 'none';
    const acc = r.accuracy;
    const cite = r.citesOwnDomain ? 'yes' : 'no';

    md += `### ${r.question}\n\n`;
    md += `- **ID:** \`${r.promptId}\` | **Cluster:** ${r.clusterId} | **Axis:** ${r.brandAxis} | **Claim:** ${r.claim}${r.words ? ` | **Words:** ${r.words}` : ''}\n`;
    md += `- **Gap class:** ${r.gapClass} | **Citation gap:** ${gap} | **Sentiment:** ${r.sentiment}\n`;
    md += `- **${ownName}:** ChatGPT=${ownChatgpt}, Gemini=${ownGemini}, Claude=${ownClaude}, AIO=${ownAio} | **Accuracy:** ${acc} | **Own domain cited:** ${cite}\n`;
    md += `- **Competitors:** ${competitors}\n`;
    const recLine = ([['ChatGPT', r.chatgpt], ['Gemini', r.gemini], ['Claude', r.claude]] as const)
      .filter(([, p]) => p?.recommended !== undefined)
      .map(([e, p]) => `${e}: ${p!.recommended!.length ? p!.recommended!.join(' > ') : 'none'}`)
      .join(' · ');
    if (recLine) md += `- **Recommended:** ${recLine}\n`;
    md += `\n`;
  }

  return md;
}

/**
 * Reports are named by date, time and scope so a --cluster run can never
 * overwrite the same day's full-panel report.
 */
export function writeReport(
  siteId: string,
  markdown: string,
  opts: { scope?: 'full' | 'partial'; cluster?: string; at?: Date } = {},
): string {
  const reportsDir = resolve(getSiteDir(siteId), 'aeo-reports');
  mkdirSync(reportsDir, { recursive: true });
  const at = opts.at ?? new Date();
  const date = at.toISOString().split('T')[0];
  const hhmm = at.toISOString().slice(11, 16).replace(':', '');
  const scope = opts.scope ?? 'full';
  const name = `${date}-${hhmm}-${scope}${opts.cluster ? `-${opts.cluster}` : ''}.md`;
  const reportPath = resolve(reportsDir, name);
  writeFileSync(reportPath, markdown);
  return reportPath;
}
