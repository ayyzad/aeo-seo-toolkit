import { readFileSync } from 'fs';
import { resolve } from 'path';
import { SITES } from '../../sites/index.js';
import type { SiteConfig, ContentTypeConfig } from './types.js';

export function getSite(id: string): SiteConfig {
  const site = SITES[id];
  if (!site) {
    throw new Error(`Unknown site: "${id}". Available: ${listSites().join(', ')}`);
  }
  return site;
}

export function listSites(): string[] {
  return Object.keys(SITES);
}

export function getSiteDir(id: string): string {
  return resolve(process.cwd(), 'sites', id);
}

export function loadSiteBrandKit(id: string): any {
  const filePath = resolve(getSiteDir(id), 'brand-kit.json');
  return JSON.parse(readFileSync(filePath, 'utf-8'));
}

export function loadSiteKnowledgeBase(id: string): any {
  const filePath = resolve(getSiteDir(id), 'knowledge-base.json');
  return JSON.parse(readFileSync(filePath, 'utf-8'));
}

export function getContentTypeConfig(site: SiteConfig, typeName: string): ContentTypeConfig {
  const ct = site.contentTypes.find((c) => c.name === typeName);
  if (!ct) {
    const available = site.contentTypes.map((c) => c.name).join(', ');
    throw new Error(`Unknown content type "${typeName}" for site "${site.id}". Available: ${available}`);
  }
  return ct;
}
