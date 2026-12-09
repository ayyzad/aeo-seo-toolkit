/**
 * Cluster article targets whose live SERPs overlap — same intent, one page.
 * Uses hostnames already fetched during coverage (no extra Serper spend).
 */

import type { ArticleTarget } from './types.js';

export function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return null;
  }
}

export function hostsFromUrls(urls: string[]): string[] {
  const seen = new Set<string>();
  for (const u of urls) {
    const h = hostnameOf(u);
    if (h) seen.add(h);
  }
  return [...seen];
}

/** Jaccard overlap of two host sets. 0 when either is empty. */
export function hostOverlap(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const bSet = new Set(b);
  let inter = 0;
  for (const h of a) if (bSet.has(h)) inter++;
  const union = new Set([...a, ...b]).size;
  return union === 0 ? 0 : inter / union;
}

export interface SerpCluster {
  keeper: ArticleTarget;
  dropped: ArticleTarget[];
}

/**
 * Greedy clustering: walk targets in input order, merge into the first cluster
 * whose host overlap is ≥ `threshold` (default 0.5 ≈ 5/10 shared hosts).
 * The keeper is the one with the higher keyword opportunity (then AEO, then first).
 */
export function clusterBySerpOverlap(
  targets: ArticleTarget[],
  threshold = 0.5,
): { kept: ArticleTarget[]; clusters: SerpCluster[] } {
  const groups: ArticleTarget[][] = [];

  for (const t of targets) {
    const hosts = t.serpHosts ?? [];
    let placed = false;
    for (const g of groups) {
      const seed = g[0];
      if (hostOverlap(hosts, seed.serpHosts ?? []) >= threshold) {
        g.push(t);
        placed = true;
        break;
      }
    }
    if (!placed) groups.push([t]);
  }

  const clusters: SerpCluster[] = [];
  const kept: ArticleTarget[] = [];
  for (const g of groups) {
    if (g.length === 1) {
      kept.push(g[0]);
      continue;
    }
    const sorted = [...g].sort(compareTargets);
    const keeper = {
      ...sorted[0],
      mergedFrom: [
        ...(sorted[0].mergedFrom ?? []),
        ...sorted.slice(1).map((t) => t.questions),
      ],
    };
    const dropped = sorted.slice(1);
    clusters.push({ keeper, dropped });
    kept.push(keeper);
  }
  return { kept, clusters };
}

function compareTargets(a: ArticleTarget, b: ArticleTarget): number {
  const oa = a.keywordScore?.opportunity ?? 0;
  const ob = b.keywordScore?.opportunity ?? 0;
  if (ob !== oa) return ob - oa;
  const aeoA = a.aeoIntel?.writingGuidance ? 1 : 0;
  const aeoB = b.aeoIntel?.writingGuidance ? 1 : 0;
  return aeoB - aeoA;
}
