import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { RedditSnapshot } from './types.js';

export function redditSnapshotDir(siteId: string, cwd = process.cwd()): string {
  return resolve(cwd, 'sites', siteId, 'reddit-snapshots');
}

export function writeRedditSnapshot(
  snapshot: RedditSnapshot,
  cwd = process.cwd(),
  opts: { promote?: boolean } = {},
): string {
  const dir = redditSnapshotDir(snapshot.meta.siteId, cwd);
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

export function readRedditSnapshot(
  siteId: string,
  which = 'latest',
  cwd = process.cwd(),
): RedditSnapshot | null {
  const dir = redditSnapshotDir(siteId, cwd);
  const file = which === 'latest' ? join(dir, 'latest.json') : join(dir, `${which}.json`);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf-8')) as RedditSnapshot;
}
