/**
 * Score a keyword (or article target) from Labs volume / difficulty / intent.
 * Pure — no HTTP. Used by hydrate and smart-next.
 */

export interface KeywordMetrics {
  keyword: string;
  searchVolume: number | null;
  difficulty: number | null;
  intent: string | null;
  cpc: number | null;
}

export interface TargetKeywordScore {
  metrics: KeywordMetrics[];
  /** 0–1: log-volume vs difficulty, with a small commercial/transactional boost. */
  opportunity: number;
  primary: KeywordMetrics | null;
}

export function parseKeywordList(keywords: string): string[] {
  return keywords
    .split(/[,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Demand 0–1 from monthly volume. 100→0.4 · 1k→0.6 · 10k→0.8 · 100k→1. */
export function volumeDemand(searchVolume: number | null | undefined): number {
  const vol = searchVolume ?? 0;
  if (vol <= 0) return 0;
  return Math.min(1, Math.log10(Math.max(1, vol)) / 5);
}

export function scoreOpportunity(m: Pick<KeywordMetrics, 'searchVolume' | 'difficulty' | 'intent'>): number {
  const demand = volumeDemand(m.searchVolume);
  const kd = m.difficulty;
  const ease = kd == null ? 0.5 : 1 - Math.min(Math.max(kd, 0), 100) / 100;
  const intentBoost =
    m.intent === 'commercial' || m.intent === 'transactional' ? 0.1 : 0;
  return Math.min(1, demand * 0.55 + ease * 0.35 + intentBoost);
}

export function scoreTargetKeywords(metrics: KeywordMetrics[]): TargetKeywordScore {
  const nonempty = metrics.filter((m) => m.keyword);
  if (!nonempty.length) {
    return { metrics: [], opportunity: 0, primary: null };
  }
  let primary = nonempty[0];
  let best = -1;
  for (const m of nonempty) {
    const s = scoreOpportunity(m);
    if (s > best) {
      best = s;
      primary = m;
    }
  }
  return { metrics: nonempty, opportunity: Math.max(0, best), primary };
}

export function collectTargetPhrases(keywords: string, questions?: string): string[] {
  const set = new Set(parseKeywordList(keywords).map((k) => k.toLowerCase()));
  const out = parseKeywordList(keywords);
  const q = (questions ?? '').trim();
  if (q && !set.has(q.toLowerCase())) out.push(q);
  return out;
}
