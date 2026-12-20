/**
 * Each site's run data (AEO runs and analyses, scans, reports, research reports and every dated `*-snapshots`
 * pull) lives in Neon, table site_files, one row per file. The files under sites/<site>/ are this machine's working copy: commands
 * read and write them as before, and `shared/with-site-data.ts` (what the npm scripts run) pulls the site's files
 * before a command and pushes what it wrote after. So a cloud session or a scheduled run starts with the whole
 * history and leaves its results in Neon, with nothing to commit.
 *
 *   npm run data -- status|pull|push [--site <id> | --all] [--force]
 *   npm run data -- export --site <id> --out <dir> [--format json|md]
 *
 * Which files count as run data is DATA_DIRS below. Inputs edited by hand (site config, brand kit, question panel,
 * ontology maps, clusters, queues) stay in git. `latest.json` pointers sync like any other file: they are the seeds
 * the ontology reads.
 *
 * Per file, nothing merges. sites/<site>/.data-sync.json remembers the hash of each file as this machine last
 * pulled or pushed it. A pull refuses to replace a file changed here since then; a push refuses to replace a row
 * another machine changed since then (each row carries a rev). --force overrides either. Files deleted locally are
 * never deleted in Neon.
 */

import { neon } from '@neondatabase/serverless';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { optional } from './config.js';

/** Folders under sites/<site>/ whose files are run data. A trailing `*` matches any folder with that ending. */
export const DATA_DIRS = ['aeo-runs', 'aeo-scans', 'aeo-reports', 'research', '*-snapshots'] as const;
// latest.json pointers are run data too: they are the seeds `npm run intelligence` reads, and a fresh clone
// that pulled only the dated files would build an empty graph.
const SKIP_FILES = new Set(['.DS_Store']);
const MANIFEST = '.data-sync.json';

export const siteDirFor = (site: string, root = process.cwd()) => resolve(root, 'sites', site);

/** Site ids from the folders under sites/ that have a site.config.ts (no need to load the configs). */
export function listSiteIds(root = process.cwd()): string[] {
  const dir = resolve(root, 'sites');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, 'site.config.ts')))
    .map((e) => e.name)
    .sort();
}

/** True when `rel` (a path inside the site folder, with / separators) is run data. */
export function isDataPath(rel: string): boolean {
  const parts = rel.split('/');
  if (parts.length < 2 || parts.some((p) => p === '' || p === '..')) return false;
  if (SKIP_FILES.has(parts[parts.length - 1]) || rel.endsWith('.tmp')) return false;
  return DATA_DIRS.some((d) => (d.startsWith('*') ? parts[0].endsWith(d.slice(1)) : parts[0] === d));
}

/** Every run-data file in the site folder, as relative paths with / separators. */
export function listLocalFiles(siteDir: string): string[] {
  if (!existsSync(siteDir)) return [];
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile()) {
        const rel = relative(siteDir, abs).split(sep).join('/');
        if (isDataPath(rel)) out.push(rel);
      }
    }
  };
  for (const e of readdirSync(siteDir, { withFileTypes: true })) {
    if (e.isDirectory() && isDataPath(`${e.name}/x`)) walk(join(siteDir, e.name));
  }
  return out.sort();
}

export const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export type Manifest = Record<string, string>;

export function readManifest(siteDir: string): Manifest {
  const p = join(siteDir, MANIFEST);
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, 'utf-8')).files ?? {};
  } catch {
    return {};
  }
}

function writeManifest(siteDir: string, files: Manifest) {
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(join(siteDir, MANIFEST), JSON.stringify({ at: new Date().toISOString(), files: sorted }, null, 2) + '\n');
}

// ── Decisions (pure, tested) ────────────────────────────────────────────────

export interface RemoteFile {
  sha: string;
  rev: number;
  size: number;
  updatedBy?: string;
  updatedAt?: string;
}

export type FileStep = 'none' | 'write' | 'conflict';

/** Pull, for one file: local = its hash here (null if missing), synced = the hash this machine last synced. */
export function planFilePull(local: string | null, synced: string | null, remote: RemoteFile | null, force = false): FileStep {
  if (!remote || local === remote.sha) return 'none';
  if (local === null) return 'write';
  if (local !== synced && !force) return 'conflict';
  return 'write';
}

/** Push, for one file. 'write' with remote null is an insert; otherwise an update that expects remote.rev. */
export function planFilePush(local: string | null, synced: string | null, remote: RemoteFile | null, force = false): FileStep {
  if (local === null || (remote && local === remote.sha)) return 'none';
  if (!remote) return 'write';
  if (remote.sha !== synced && !force) return 'conflict';
  return 'write';
}

// ── Neon ────────────────────────────────────────────────────────────────────

/** One parameterised statement. Neon's HTTP driver in use; tests pass a node-postgres pool instead. */
export type Query = (text: string, params?: unknown[]) => Promise<Array<Record<string, any>>>;

export const isConfigured = () => !!optional('DATABASE_URL', '');

let defaultQuery: Query | null = null;
function neonQuery(): Query {
  if (defaultQuery) return defaultQuery;
  const url = optional('DATABASE_URL', '');
  if (!url) throw new Error('DATABASE_URL is not set (.env or the environment). It is the same Neon database as the ledger.');
  const sql = neon(url);
  defaultQuery = (text, params) => sql.query(text, params ?? []) as Promise<Array<Record<string, any>>>;
  return defaultQuery;
}

export const TABLE_SQL = `create table if not exists site_files (
  site        text        not null,
  path        text        not null,
  sha256      text        not null,
  size        integer     not null,
  encoding    text        not null check (encoding in ('identity', 'gzip')),
  bytes       bytea       not null,
  rev         integer     not null default 1,
  updated_at  timestamptz not null default now(),
  updated_by  text        not null,
  primary key (site, path)
)`;

const ready = new WeakSet<Query>();
async function ensureTable(q: Query) {
  if (ready.has(q)) return;
  await q(TABLE_SQL);
  ready.add(q);
}

const who = () => process.env.LEDGER_BY || `${userInfo().username}@${hostname()}`;

export async function remoteFiles(site: string, q: Query = neonQuery()): Promise<Map<string, RemoteFile>> {
  await ensureTable(q);
  const rows = await q('select path, sha256, rev, size, updated_by, updated_at from site_files where site = $1', [site]);
  return new Map(
    rows.map((r) => [
      r.path as string,
      { sha: r.sha256, rev: Number(r.rev), size: Number(r.size), updatedBy: r.updated_by, updatedAt: new Date(r.updated_at).toISOString() },
    ]),
  );
}

/** Text files are stored gzipped; a file that is already .gz is stored as it is. */
function encode(rel: string, bytes: Buffer): { encoding: 'identity' | 'gzip'; stored: Buffer } {
  return rel.endsWith('.gz') ? { encoding: 'identity', stored: bytes } : { encoding: 'gzip', stored: gzipSync(bytes) };
}
const decode = (encoding: string, stored: Buffer) => (encoding === 'gzip' ? gunzipSync(stored) : stored);

/** Reads file contents from Neon in batches of about `batchBytes`, so no single response gets large. */
async function download(site: string, paths: string[], heads: Map<string, RemoteFile>, q: Query, batchBytes = 8 << 20) {
  const out = new Map<string, Buffer>();
  let batch: string[] = [];
  let size = 0;
  const flush = async () => {
    if (!batch.length) return;
    const rows = await q("select path, encoding, encode(bytes, 'base64') as b64 from site_files where site = $1 and path = any($2)", [site, batch]);
    for (const r of rows) out.set(r.path, decode(r.encoding, Buffer.from(String(r.b64).replace(/\s+/g, ''), 'base64')));
    batch = [];
    size = 0;
  };
  for (const p of paths) {
    batch.push(p);
    size += heads.get(p)?.size ?? 0;
    if (size >= batchBytes) await flush();
  }
  await flush();
  return out;
}

export interface SyncReport {
  site: string;
  wrote: string[];
  unchanged: number;
  conflicts: string[];
}

export async function pull(site: string, opts: { force?: boolean; root?: string; query?: Query } = {}): Promise<SyncReport> {
  const q = opts.query ?? neonQuery();
  const siteDir = siteDirFor(site, opts.root);
  const manifest = readManifest(siteDir);
  const heads = await remoteFiles(site, q);
  const toWrite: string[] = [];
  const conflicts: string[] = [];
  let unchanged = 0;
  for (const [rel, remote] of heads) {
    if (!isDataPath(rel)) continue;
    const abs = join(siteDir, rel);
    const local = existsSync(abs) ? sha256(readFileSync(abs)) : null;
    const step = planFilePull(local, manifest[rel] ?? null, remote, opts.force);
    if (step === 'conflict') conflicts.push(rel);
    else if (step === 'write') toWrite.push(rel);
    else {
      unchanged++;
      if (local === remote.sha) manifest[rel] = remote.sha;
    }
  }
  const contents = await download(site, toWrite, heads, q);
  for (const rel of toWrite) {
    const bytes = contents.get(rel);
    if (!bytes) continue;
    if (sha256(bytes) !== heads.get(rel)!.sha) throw new Error(`${site}/${rel} came back from Neon with a different hash; nothing more was written.`);
    const abs = join(siteDir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    const tmp = `${abs}.incoming-${process.pid}`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, abs);
    manifest[rel] = heads.get(rel)!.sha;
  }
  if (existsSync(siteDir)) writeManifest(siteDir, manifest);
  return { site, wrote: toWrite, unchanged, conflicts };
}

export async function push(site: string, opts: { force?: boolean; root?: string; query?: Query } = {}): Promise<SyncReport> {
  const q = opts.query ?? neonQuery();
  const siteDir = siteDirFor(site, opts.root);
  const manifest = readManifest(siteDir);
  const heads = await remoteFiles(site, q);
  const wrote: string[] = [];
  const conflicts: string[] = [];
  let unchanged = 0;
  for (const rel of listLocalFiles(siteDir)) {
    const bytes = readFileSync(join(siteDir, rel));
    const local = sha256(bytes);
    const remote = heads.get(rel) ?? null;
    const step = planFilePush(local, manifest[rel] ?? null, remote, opts.force);
    if (step === 'conflict') {
      conflicts.push(rel);
      continue;
    }
    if (step === 'none') {
      unchanged++;
      manifest[rel] = local;
      continue;
    }
    const { encoding, stored } = encode(rel, bytes);
    const params = [site, rel, local, bytes.length, encoding, stored.toString('hex'), who()];
    const rows = remote
      ? await q(
          `update site_files set sha256 = $3, size = $4, encoding = $5, bytes = decode($6, 'hex'), rev = rev + 1,
             updated_at = now(), updated_by = $7
           where site = $1 and path = $2 and rev = $8 returning rev`,
          [...params, remote.rev],
        )
      : await q(
          `insert into site_files (site, path, sha256, size, encoding, bytes, updated_by)
           values ($1, $2, $3, $4, $5, decode($6, 'hex'), $7) on conflict (site, path) do nothing returning rev`,
          params,
        );
    if (!rows[0]) {
      conflicts.push(rel); // another machine wrote it between our read and this write
      continue;
    }
    manifest[rel] = local;
    wrote.push(rel);
  }
  writeManifest(siteDir, manifest);
  return { site, wrote, unchanged, conflicts };
}

export async function status(site: string, opts: { root?: string; query?: Query } = {}) {
  const q = opts.query ?? neonQuery();
  const siteDir = siteDirFor(site, opts.root);
  const manifest = readManifest(siteDir);
  const heads = await remoteFiles(site, q);
  const local = new Map(listLocalFiles(siteDir).map((rel) => [rel, sha256(readFileSync(join(siteDir, rel)))]));
  const count = { same: 0, toPull: 0, toPush: 0, conflict: 0, onlyHere: 0, onlyInNeon: 0 };
  const conflicts: string[] = [];
  for (const rel of new Set([...local.keys(), ...heads.keys()])) {
    const l = local.get(rel) ?? null;
    const r = heads.get(rel) ?? null;
    if (l && r && l === r.sha) count.same++;
    else if (!r) count.onlyHere++;
    else if (!l) count.onlyInNeon++;
    else {
      const pullStep = planFilePull(l, manifest[rel] ?? null, r);
      const pushStep = planFilePush(l, manifest[rel] ?? null, r);
      if (pullStep === 'write') count.toPull++;
      else if (pushStep === 'write') count.toPush++;
      else (count.conflict++, conflicts.push(rel));
    }
  }
  const bytes = [...heads.values()].reduce((s, f) => s + f.size, 0);
  return { site, ...count, neonFiles: heads.size, neonMB: Math.round((bytes / 1048576) * 10) / 10, conflicts };
}

/** Reads one file's contents from Neon (for export and tools that want history without a working copy). */
export async function readRemoteFiles(site: string, paths: string[], q: Query = neonQuery()) {
  const heads = await remoteFiles(site, q);
  return download(site, paths.filter((p) => heads.has(p)), heads, q);
}

// ── Export ──────────────────────────────────────────────────────────────────

/** The ledger as a readable Markdown page: suggested and in-progress actions first, then the rest, grouped by status. */
const DRIVEN_BY: Record<string, string> = { aeo: 'AEO', seo: 'SEO', 'aeo+seo': 'AEO + SEO' };

export function ledgerMarkdown(site: string, actions: Array<Record<string, any>>): string {
  const order = ['suggested', 'in_progress', 'sent', 'done', 'verified', 'dismissed', 'superseded'];
  const byStatus = new Map<string, Array<Record<string, any>>>();
  for (const a of actions) {
    const s = String(a.status ?? 'suggested');
    if (!byStatus.has(s)) byStatus.set(s, []);
    byStatus.get(s)!.push(a);
  }
  const statuses = [...byStatus.keys()].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b));
  const cell = (v: unknown) => String(v ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
  const lines = [`# Action ledger: ${site}`, '', `${actions.length} actions, exported ${new Date().toISOString().slice(0, 10)}.`, ''];
  for (const s of statuses) {
    const rows = byStatus.get(s)!;
    lines.push(`## ${s} (${rows.length})`, '', '| id | driven by | tactic | priority | title | target |', '|---|---|---|---|---|---|');
    for (const a of rows) lines.push(`| ${cell(a.id)} | ${cell(DRIVEN_BY[a.driver] ?? (a.source === 'manual' ? 'manual' : ''))} | ${cell(a.tactic)} | ${cell(a.priority)} | ${cell(a.title)} | ${cell(a.target ?? a.subject)} |`);
    lines.push('');
  }
  return lines.join('\n');
}

export const fileSize = (abs: string) => (existsSync(abs) ? statSync(abs).size : 0);
