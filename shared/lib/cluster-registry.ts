import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { getSiteDir } from '../sites/registry.js';

export interface LinkTarget {
  slug: string;
  title: string;
  keywords: string[];
  /**
   * How the target must be characterised when linked. Without this the writer
   * infers a stance from surrounding context, which can invert the intended
   * positioning (e.g. framing an owned property as part of a problem the
   * article criticises).
   */
  framing?: string;
}

export function loadLinkTargets(siteId: string): LinkTarget[] {
  const filePath = resolve(getSiteDir(siteId), 'link-targets.json');
  if (!existsSync(filePath)) return [];
  return JSON.parse(readFileSync(filePath, 'utf-8'));
}

export interface SpokeRef {
  slug: string;
  anchorText: string;
}

/**
 * Clusters paused until live SERP + Labs show a winnable query. Add an entry when `ranks` shows a
 * cluster's target keyword has no page-one rank you can win:
 *
 *   'cluster-id': 'Why it is paused and what would unpause it.'
 *
 * `produce` / `smart-next` skip these unless --force. Discovery hydrate skips them;
 * explicit `hydrate --cluster <paused-id>` still runs so the queue can be refilled.
 */
export const PAUSED_CLUSTERS: Record<string, string> = {};

export function pausedReason(clusterId: string): string | undefined {
  return PAUSED_CLUSTERS[clusterId];
}

export interface ClusterDef {
  id: string;
  title: string;
  targetKeyword: string;
  description: string;
  hubSlug: string | null;
  spokes: SpokeRef[];
  status: 'planning' | 'in-progress' | 'complete';
  /**
   * Content-type key used to categorise posts whose own type has no category —
   * hubs, most notably, since `hub-article` is a format rather than a topic and
   * the right category depends on which cluster the hub belongs to.
   */
  category?: string;
}

function clustersPath(siteId: string): string {
  return resolve(getSiteDir(siteId), 'clusters.json');
}

export function loadClusters(siteId: string): ClusterDef[] {
  const p = clustersPath(siteId);
  if (!existsSync(p)) return [];
  return JSON.parse(readFileSync(p, 'utf-8'));
}

export function getCluster(siteId: string, clusterId: string): ClusterDef | null {
  const clusters = loadClusters(siteId);
  return clusters.find((c) => c.id === clusterId) ?? null;
}

export function updateCluster(siteId: string, clusterId: string, updates: Partial<ClusterDef>): void {
  const clusters = loadClusters(siteId);
  const idx = clusters.findIndex((c) => c.id === clusterId);
  if (idx === -1) {
    throw new Error(`Cluster "${clusterId}" not found for site "${siteId}"`);
  }
  clusters[idx] = { ...clusters[idx], ...updates };
  writeFileSync(clustersPath(siteId), JSON.stringify(clusters, null, 2) + '\n');
}

export function addSpoke(siteId: string, clusterId: string, spoke: SpokeRef): void {
  const clusters = loadClusters(siteId);
  const idx = clusters.findIndex((c) => c.id === clusterId);
  if (idx === -1) {
    throw new Error(`Cluster "${clusterId}" not found for site "${siteId}"`);
  }
  const existing = clusters[idx].spokes.find((s) => s.slug === spoke.slug);
  if (existing) return; // already registered
  clusters[idx].spokes.push(spoke);
  writeFileSync(clustersPath(siteId), JSON.stringify(clusters, null, 2) + '\n');
}
