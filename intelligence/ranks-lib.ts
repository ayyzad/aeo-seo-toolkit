/**
 * Collect intended keywords for rank tracking (cluster targetKeyword, spoke
 * anchors, queued questions) and diff two snapshots.
 */

import { loadClusters } from '../shared/lib/cluster-registry.js';
import { listDone, listQueue, listQueueIds } from '../shared/lib/queue.js';
import type { OrganicSerpItem } from '../shared/lib/dataforseo.js';
import { findDomainRank } from '../shared/lib/dataforseo.js';

export interface RankSeed {
  keyword: string;
  clusterId: string | null;
  source: 'cluster' | 'spoke' | 'queue' | 'done';
  slug?: string;
}

export interface RankRow {
  keyword: string;
  clusterId: string | null;
  source: RankSeed['source'];
  slug?: string;
  ourRank: number | null;
  ourUrl: string | null;
  topDomain: string | null;
  topTitle: string | null;
  depth: number;
  costUsd: number;
}

export interface RankSnapshot {
  meta: {
    siteId: string;
    generatedAt: string;
    depth: number;
    totalCostUsd: number;
    schemaVersion: 1;
  };
  rows: RankRow[];
}

export function collectRankSeeds(siteId: string, clusterFilter?: string): RankSeed[] {
  const out: RankSeed[] = [];
  const seen = new Set<string>();
  const add = (s: RankSeed) => {
    const key = s.keyword.trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ ...s, keyword: s.keyword.trim() });
  };

  for (const c of loadClusters(siteId)) {
    if (clusterFilter && c.id !== clusterFilter) continue;
    if (c.targetKeyword) add({ keyword: c.targetKeyword, clusterId: c.id, source: 'cluster' });
    for (const sp of c.spokes) {
      if (sp.anchorText) add({ keyword: sp.anchorText, clusterId: c.id, source: 'spoke', slug: sp.slug });
    }
  }

  for (const qid of listQueueIds(siteId)) {
    if (clusterFilter && qid !== clusterFilter) continue;
    const clusterId = qid === '_standalone' ? null : qid;
    for (const e of listQueue(siteId, qid).slice(0, 8)) {
      const q = String(e.questions ?? '').trim();
      if (q) add({ keyword: q, clusterId, source: 'queue' });
    }
    const done = listDone(siteId, qid);
    for (const e of done.slice(-5)) {
      const q = String(e.questions ?? '').trim();
      if (q) add({ keyword: q, clusterId, source: 'done', slug: e.slug });
    }
  }

  return out;
}

export function rowFromSerp(
  seed: RankSeed,
  items: OrganicSerpItem[],
  hostname: string,
  depth: number,
  costUsd: number,
): RankRow {
  const hit = findDomainRank(items, hostname);
  const top = items.find((i) => i.type === 'organic' || !i.type) ?? items[0];
  return {
    keyword: seed.keyword,
    clusterId: seed.clusterId,
    source: seed.source,
    slug: seed.slug,
    ourRank: hit?.rank ?? null,
    ourUrl: hit?.url ?? null,
    topDomain: top?.domain || null,
    topTitle: top?.title || null,
    depth,
    costUsd,
  };
}

export function rankDelta(
  current: RankRow,
  previous: RankRow | undefined,
): { prev: number | null; delta: number | null } {
  const prev = previous?.ourRank ?? null;
  if (current.ourRank == null || prev == null) return { prev, delta: null };
  // Positive delta = improved (moved toward 1)
  return { prev, delta: prev - current.ourRank };
}
