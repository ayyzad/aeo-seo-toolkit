import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import chalk from 'chalk';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import type {
  AeoPrompt,
  AeoPromptPanel,
  AeoPromptPanelLegacy,
  BrandAxis,
  ClaimCode,
  PromptIntent,
  PromptJourney,
  PromptWords,
} from './types.js';

/** Flat entry used by the monitor (legacy field contentType = clusterId). */
export interface BenchmarkEntry {
  id: string;
  question: string;
  /** Cluster ID (legacy name: contentType). */
  contentType: string;
  clusterId: string;
  brandAxis: BrandAxis;
  intent: PromptIntent;
  journey: PromptJourney;
  claim: ClaimCode;
  intelSources: string[];
  words?: PromptWords;
}

/** What the legacy (v1) panel inference treats as "our brand" and "a competitor". */
export interface InferenceHints {
  /** Lower-case strings that mark a prompt as branded (brand name, domain). */
  brandTerms: string[];
  /** Competitor names; a prompt naming one (and not us) is competitor-seeded. */
  competitors: string[];
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Brand terms from the site config and competitors from knowledge-base.json, when present. */
function inferenceHints(siteId: string): InferenceHints {
  const brandTerms: string[] = [];
  const competitors: string[] = [];
  try {
    const site = getSite(siteId);
    brandTerms.push(site.displayName.toLowerCase(), site.domain.toLowerCase(), ...site.analytics.brandTerms);
  } catch {
    // Unknown site id: no brand terms, so nothing is inferred as branded.
  }
  const kbPath = resolve(getSiteDir(siteId), 'knowledge-base.json');
  if (existsSync(kbPath)) {
    try {
      const kb = JSON.parse(readFileSync(kbPath, 'utf-8'));
      for (const c of kb.competitors ?? []) {
        const name = typeof c === 'string' ? c : c?.name;
        if (typeof name === 'string') competitors.push(name.replace(/\s*\(.*\)\s*$/, '').trim());
      }
    } catch {
      // Malformed knowledge base: treat as no competitors.
    }
  }
  return { brandTerms: [...new Set(brandTerms.filter(Boolean))], competitors: competitors.filter(Boolean) };
}

export function defaultsFromQuestion(
  question: string,
  clusterId: string,
  hints: InferenceHints = { brandTerms: [], competitors: [] },
): Pick<BenchmarkEntry, 'brandAxis' | 'intent' | 'journey' | 'claim'> {
  if (typeof question !== 'string') {
    throw new Error(`AEO panel: prompt question is ${typeof question} — check aeo-curated-queries.json format`);
  }
  const q = question.toLowerCase();
  const branded = hints.brandTerms.some((t) => q.includes(t));
  const competitorSeeded =
    hints.competitors.length > 0 &&
    new RegExp(`\\b(${hints.competitors.map(escapeRe).join('|')})\\b`, 'i').test(question) &&
    !branded;

  let brandAxis: BrandAxis = 'unbranded';
  if (branded) brandAxis = 'branded';
  else if (competitorSeeded) brandAxis = 'competitor-seeded';

  let claim: ClaimCode = clusterId;
  if (/how to (choose|pick|buy)|what to look for|buying guide|things to consider/.test(q)) claim = 'buying-criteria';
  else if (/\b(vs\.?|versus|compared? (to|with))\b/.test(q)) claim = 'competitive-compare';
  else if (/alternatives? to|instead of|similar to|competitors?\b/.test(q)) claim = 'alternatives';
  else if (/price|pricing|cost|cheap|afford|worth it|budget/.test(q)) claim = 'pricing';
  else if (/where (to|can i) buy|in stock|ship(s|ping)?\b|deliver|available in/.test(q)) claim = 'availability';
  else if (/\bhow (do|to|can)\b|set ?up|clean|descal|maintain|troubleshoot/.test(q)) claim = 'how-to';
  else if (/\b(best|top)\b/.test(q)) claim = 'category-leader';
  else if (branded) claim = 'product-identity';

  const intent: PromptIntent = branded
    ? 'navigational'
    : /best|alternative|compare|should i|which/.test(q)
      ? 'commercial'
      : 'informational';

  const journey: PromptJourney = /vs|compare|or|alternative|like /.test(q)
    ? 'compare'
    : /best|which|should/.test(q)
      ? 'choose'
      : 'learn';

  return { brandAxis, intent, journey, claim };
}

function promptToEntry(p: AeoPrompt): BenchmarkEntry {
  return {
    id: p.id,
    question: p.question,
    contentType: p.clusterId,
    clusterId: p.clusterId,
    brandAxis: p.brandAxis,
    intent: p.intent,
    journey: p.journey,
    claim: p.claim,
    intelSources: p.intelSources ?? [],
    ...(p.words === 'category' || p.words === 'buyer' ? { words: p.words } : {}),
  };
}

function isV2Panel(raw: unknown): raw is AeoPromptPanel {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    (raw as AeoPromptPanel).version >= 2 &&
    Array.isArray((raw as AeoPromptPanel).prompts)
  );
}

/**
 * Load the raw curated file (v2 panel or legacy cluster map).
 */
export function loadRawPanel(siteId: string): {
  panel: AeoPromptPanel | null;
  legacy: AeoPromptPanelLegacy | null;
} {
  const curatedPath = resolve(getSiteDir(siteId), 'aeo-curated-queries.json');
  if (!existsSync(curatedPath)) {
    console.log(chalk.yellow('  No aeo-curated-queries.json found'));
    return { panel: null, legacy: null };
  }
  const raw = JSON.parse(readFileSync(curatedPath, 'utf-8'));
  if (isV2Panel(raw)) return { panel: raw, legacy: null };
  return { panel: null, legacy: raw as AeoPromptPanelLegacy };
}

/**
 * Load benchmarks grouped by cluster ID.
 */
export function loadBenchmarksByCluster(siteId: string): Map<string, string[]> {
  const { panel, legacy } = loadRawPanel(siteId);
  const map = new Map<string, string[]>();

  if (panel) {
    for (const p of panel.prompts) {
      const list = map.get(p.clusterId) ?? [];
      list.push(p.question);
      map.set(p.clusterId, list);
    }
  } else if (legacy) {
    for (const [clusterId, questions] of Object.entries(legacy)) {
      if (Array.isArray(questions) && questions.length > 0) {
        map.set(clusterId, questions);
      }
    }
  }

  const totalQueries = [...map.values()].reduce((sum, qs) => sum + qs.length, 0);
  console.log(chalk.dim(`  Loaded ${totalQueries} benchmark queries across ${map.size} clusters`));
  return map;
}

/**
 * Load full benchmark entries (v2 taxonomy when available; inferred for legacy).
 */
export function loadBenchmarks(siteId: string): BenchmarkEntry[] {
  const { panel, legacy } = loadRawPanel(siteId);
  const entries: BenchmarkEntry[] = [];

  if (panel) {
    for (const p of panel.prompts) {
      entries.push(promptToEntry(p));
    }
    console.log(
      chalk.dim(
        `  Loaded ${entries.length} AEO prompts (panel ${panel.panelId}, frozen ${panel.frozenAt})`,
      ),
    );
    return entries;
  }

  if (legacy) {
    const hints = inferenceHints(siteId);
    for (const [clusterId, questions] of Object.entries(legacy)) {
      if (!Array.isArray(questions)) continue;
      questions.forEach((question, i) => {
        const inferred = defaultsFromQuestion(question, clusterId, hints);
        entries.push({
          id: `${clusterId}-${i + 1}`,
          question,
          contentType: clusterId,
          clusterId,
          ...inferred,
          intelSources: ['legacy'],
        });
      });
    }
    console.log(chalk.dim(`  Loaded ${entries.length} benchmark queries (legacy v1 format)`));
  }

  return entries;
}

export function filterBenchmarksByCluster(
  entries: BenchmarkEntry[],
  clusterId: string,
): BenchmarkEntry[] {
  return entries.filter((e) => e.clusterId === clusterId);
}
