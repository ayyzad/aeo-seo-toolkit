import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getSiteDir } from '../sites/registry.js';
import {
  buildAccountSummaries,
  buildCompetitiveRollup,
} from './normalize.js';
import type { SocialAccountConfig, SocialPost, SocialSnapshot } from './types.js';

export function buildSocialSnapshot(args: {
  siteId: string;
  posts: SocialPost[];
  accounts: SocialAccountConfig[];
  accountsFailed: number;
}): SocialSnapshot {
  const byAccount = buildAccountSummaries(args.posts, args.accounts);
  const topPosts = [...args.posts]
    .sort((a, b) => b.metrics.engagement - a.metrics.engagement)
    .slice(0, 15);
  const competitive = buildCompetitiveRollup(args.posts);

  return {
    meta: {
      siteId: args.siteId,
      generatedAt: new Date().toISOString(),
      source: 'firecrawl',
      schemaVersion: 1,
      accountsScraped: byAccount.filter((a) => a.posts > 0).length,
      accountsFailed: args.accountsFailed,
    },
    posts: args.posts,
    byAccount,
    topPosts,
    competitive,
  };
}

export function socialSnapshotDir(siteId: string, cwd = process.cwd()): string {
  return resolve(cwd, 'sites', siteId, 'social-snapshots');
}

export function writeSocialSnapshot(
  snapshot: SocialSnapshot,
  cwd = process.cwd(),
  opts: { promote?: boolean } = {},
): string {
  const dir = socialSnapshotDir(snapshot.meta.siteId, cwd);
  mkdirSync(dir, { recursive: true });
  const day = snapshot.meta.generatedAt.slice(0, 10);
  const file = join(dir, `${day}.json`);
  const json = JSON.stringify(snapshot, null, 2) + '\n';
  writeFileSync(file, json);
  // `latest.json` is the only seed the ontology reads: a filtered (--account,
  // --platform, --domain …) or failed run must not replace a complete one.
  if (opts.promote ?? true) writeFileSync(join(dir, 'latest.json'), json);
  else console.log(`  latest.json left unchanged (partial or failed run) — this run is in ${file}`);
  return file;
}

export function readSocialSnapshot(
  siteId: string,
  which: string = 'latest',
  cwd = process.cwd(),
): SocialSnapshot | null {
  const dir = socialSnapshotDir(siteId, cwd);
  const file =
    which === 'latest' ? join(dir, 'latest.json') : join(dir, `${which}.json`);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf-8')) as SocialSnapshot;
}

/** Convenience: registry path for docs */
export function socialAccountsPath(siteId: string): string {
  return resolve(getSiteDir(siteId), 'social-accounts.json');
}
