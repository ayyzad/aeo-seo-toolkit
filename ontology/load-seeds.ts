import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getSiteDir } from '../shared/sites/registry.js';

export type SeedName =
  | 'seo'
  | 'social'
  | 'reddit'
  | 'competitor-content'
  | 'ads-intel'
  | 'keyword-intel'
  | 'singular'
  | 'app-store'
  /** Local businesses: name, address and phone on the site's pages, and the map results (npm run local-presence). */
  | 'local'
  /** Online stores: product markup and shopping results (npm run store-presence). */
  | 'store'
  /** The latest AEO analysis (tools/aeo-proof/analyze.mjs), on canonical ids. */
  | 'aeo';

const SEED_PATHS: Record<SeedName, string> = {
  seo: 'seo-snapshots/latest.json',
  social: 'social-snapshots/latest.json',
  reddit: 'reddit-snapshots/latest.json',
  'competitor-content': 'competitor-content-snapshots/latest.json',
  'ads-intel': 'ads-intel-snapshots/latest.json',
  'keyword-intel': 'keyword-intel-snapshots/latest.json',
  singular: 'singular-snapshots/latest.json',
  'app-store': 'app-store-snapshots/latest.json',
  local: 'local-snapshots/latest.json',
  store: 'store-snapshots/latest.json',
  aeo: 'aeo-runs/latest.json',
};

export function loadSeedJson<T = unknown>(siteId: string, name: SeedName): T | null {
  const rel = SEED_PATHS[name];
  const path = resolve(getSiteDir(siteId), rel);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as T;
  } catch {
    return null;
  }
}

export function listLoadedSeeds(siteId: string): SeedName[] {
  return (Object.keys(SEED_PATHS) as SeedName[]).filter((n) => {
    const path = resolve(getSiteDir(siteId), SEED_PATHS[n]);
    return existsSync(path);
  });
}
