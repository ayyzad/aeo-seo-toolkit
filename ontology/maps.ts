import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getSiteDir } from '../shared/sites/registry.js';
import { brandOntId, themeOntId } from './ids.js';
import type { GraphBuilder } from './graph.js';

export interface BrandMapEntry {
  slug: string;
  name: string;
  role: 'own' | 'competitor';
  aliases: string[];
  domains: string[];
}

export interface ThemeMapEntry {
  code: string;
  label: string;
  patterns: string[];
}

export interface OntologyMaps {
  brands: BrandMapEntry[];
  themes: ThemeMapEntry[];
  themeRegex: Array<{ code: string; re: RegExp }>;
  brandByAlias: Map<string, BrandMapEntry>;
  brandByDomain: Map<string, BrandMapEntry>;
}

export function mapsDir(siteId: string): string {
  return resolve(getSiteDir(siteId), 'ontology', 'maps');
}

export function loadOntologyMaps(siteId: string): OntologyMaps {
  const dir = mapsDir(siteId);
  const brandsPath = resolve(dir, 'brands.json');
  const themesPath = resolve(dir, 'themes.json');

  const brands: BrandMapEntry[] = existsSync(brandsPath)
    ? (JSON.parse(readFileSync(brandsPath, 'utf-8')).brands ?? [])
    : [];
  const themes: ThemeMapEntry[] = existsSync(themesPath)
    ? (JSON.parse(readFileSync(themesPath, 'utf-8')).themes ?? [])
    : [];

  const brandByAlias = new Map<string, BrandMapEntry>();
  const brandByDomain = new Map<string, BrandMapEntry>();
  for (const b of brands) {
    brandByAlias.set(b.name.toLowerCase(), b);
    brandByAlias.set(b.slug.toLowerCase(), b);
    for (const a of b.aliases) brandByAlias.set(a.toLowerCase(), b);
    for (const d of b.domains) brandByDomain.set(d.toLowerCase().replace(/^www\./, ''), b);
  }

  const themeRegex = themes.map((t) => ({
    code: t.code,
    re: new RegExp(t.patterns.map((p) => `(?:${p})`).join('|'), 'i'),
  }));

  return { brands, themes, themeRegex, brandByAlias, brandByDomain };
}

export function resolveBrand(
  maps: OntologyMaps,
  textOrDomain: string,
): BrandMapEntry | null {
  const raw = textOrDomain.trim().toLowerCase();
  if (!raw) return null;
  if (maps.brandByAlias.has(raw)) return maps.brandByAlias.get(raw)!;

  // domain from url
  try {
    const host = new URL(raw.startsWith('http') ? raw : `https://${raw}`).hostname
      .replace(/^www\./, '')
      .toLowerCase();
    if (maps.brandByDomain.has(host)) return maps.brandByDomain.get(host)!;
    for (const [d, b] of maps.brandByDomain) {
      if (host === d || host.endsWith(`.${d}`)) return b;
    }
  } catch {
    /* not a url */
  }

  // substring alias (longer first)
  const aliases = [...maps.brandByAlias.keys()].sort((a, b) => b.length - a.length);
  for (const a of aliases) {
    if (a.length >= 4 && raw.includes(a)) return maps.brandByAlias.get(a)!;
  }
  return null;
}

export function matchThemes(maps: OntologyMaps, text: string): string[] {
  if (!text) return [];
  const codes: string[] = [];
  for (const { code, re } of maps.themeRegex) {
    if (re.test(text)) codes.push(code);
  }
  return codes;
}

/** Seed Site, Brand, Theme objects from maps. */
export function seedMapObjects(g: GraphBuilder, maps: OntologyMaps, siteId: string): void {
  g.ensure(`site:${siteId}`, 'Site', siteId, { siteId });

  for (const b of maps.brands) {
    g.ensure(brandOntId(b.slug), 'Brand', b.name, {
      slug: b.slug,
      role: b.role,
      aliases: b.aliases,
      domains: b.domains,
    });
  }

  for (const t of maps.themes) {
    g.ensure(themeOntId(t.code), 'Theme', t.label, {
      code: t.code,
      patterns: t.patterns,
    });
  }
}
