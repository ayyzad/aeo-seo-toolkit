import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getSiteDir } from '../sites/registry.js';
import type { SocialAccountConfig, SocialPlatform, SocialRegistry } from './types.js';

const DEFAULT_ACTORS: SocialRegistry['actors'] = {
  // Official / widely used store actors — override in social-accounts.json if needed
  instagram: 'apify/instagram-scraper',
  // Full scraper (not free-tiktok-scraper): better profile depth + subtitle fields
  tiktok: 'clockworks/tiktok-scraper',
  // Facebook is first-class (page posts) — not optional
  facebook: 'apify/facebook-posts-scraper',
};

export function loadSocialRegistry(siteId: string): SocialRegistry {
  const path = resolve(getSiteDir(siteId), 'social-accounts.json');
  if (!existsSync(path)) {
    return {
      actors: { ...DEFAULT_ACTORS },
      resultsLimit: 20,
      accounts: [],
    };
  }
  const raw = JSON.parse(readFileSync(path, 'utf-8')) as Partial<SocialRegistry>;
  return {
    actors: { ...DEFAULT_ACTORS, ...raw.actors },
    resultsLimit: raw.resultsLimit ?? 20,
    accounts: (raw.accounts ?? []).map(normalizeAccount),
  };
}

function normalizeAccount(a: SocialAccountConfig): SocialAccountConfig {
  return {
    ...a,
    username: a.username.replace(/^@/, '').trim(),
    enabled: a.enabled !== false,
  };
}

export function enabledAccounts(
  registry: SocialRegistry,
  opts: { role?: 'own' | 'competitor'; platform?: SocialPlatform } = {},
): SocialAccountConfig[] {
  return registry.accounts.filter((a) => {
    if (a.enabled === false) return false;
    if (!a.username) return false;
    if (opts.role && a.role !== opts.role) return false;
    if (opts.platform && a.platform !== opts.platform) return false;
    return true;
  });
}

/**
 * Resolve explicit account selectors (id and/or @username).
 * Explicit selection bypasses enabled:false so you can scrape one disabled row.
 * Throws if any selector matches nothing.
 */
export function resolveAccounts(
  registry: SocialRegistry,
  selectors: string[],
): SocialAccountConfig[] {
  const out: SocialAccountConfig[] = [];
  const seen = new Set<string>();

  for (const raw of selectors) {
    const key = raw.replace(/^@/, '').trim().toLowerCase();
    if (!key) continue;
    const match = registry.accounts.find(
      (a) =>
        a.id.toLowerCase() === key ||
        a.username.toLowerCase() === key ||
        (a.brand && a.brand.toLowerCase() === key),
    );
    if (!match) {
      const known = registry.accounts
        .map((a) => `${a.id} (@${a.username})`)
        .join(', ');
      throw new Error(`Unknown social account "${raw}". Known: ${known || '(none)'}`);
    }
    if (seen.has(match.id)) continue;
    seen.add(match.id);
    out.push(match);
  }

  return out;
}

export function actorForPlatform(
  registry: SocialRegistry,
  platform: SocialPlatform,
): string {
  if (platform === 'instagram') return registry.actors.instagram;
  if (platform === 'tiktok') return registry.actors.tiktok;
  if (platform === 'facebook') {
    const fb = registry.actors.facebook;
    if (!fb) {
      throw new Error(
        'Facebook actor is required. Set actors.facebook in social-accounts.json (e.g. apify/facebook-posts-scraper).',
      );
    }
    return fb;
  }
  throw new Error(`Unknown platform: ${platform}`);
}
