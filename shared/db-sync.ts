/**
 * Each site's pipeline database (data/<site>.db: runs, articles, LLM usage, SERP and scrape caches) is a
 * SQLite file on whichever machine ran the pipeline. A cloud session starts from a fresh clone, so it
 * could not resume a run (`finish`) drafted on another machine. This keeps one copy per site in Neon
 * (table site_db, next to the ledger) and moves it with two explicit commands:
 *
 *   pull — replace the local file with Neon's copy
 *   push — replace Neon's copy with the local file
 *
 * Nothing merges. Each copy carries a version; the file `data/<site>.db.sync.json` remembers the version
 * this machine last pulled or pushed and a hash of the tables' contents at that moment. A pull refuses
 * when the local file has changes Neon does not have, and a push refuses when Neon moved on since this
 * machine last synced, so neither side's work is overwritten without --force. A pull always keeps the
 * replaced file as data/<site>.db.bak-<time>.
 *
 * Changes are detected on table contents, not file bytes: SQLite rewrites header fields when a file is
 * opened in WAL mode or vacuumed, so two byte-different files can hold the same rows.
 */

import Database from 'better-sqlite3';
import { neon } from '@neondatabase/serverless';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { optional } from './config.js';
import { DATA_DIR } from './db.js';

export interface SyncState {
  version: number;
  contentHash: string;
  at: string;
}

export interface RemoteHead {
  version: number;
  contentHash: string;
  size: number;
  updatedAt: string;
  updatedBy: string;
}

export const dbPathFor = (site: string) => resolve(DATA_DIR, `${site}.db`);
const statePathFor = (site: string) => `${dbPathFor(site)}.sync.json`;

/** sha256 over every table's rows in rowid order; the same rows give the same hash whatever the file header says. */
export function contentHash(path: string): string {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const hash = createHash('sha256');
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .pluck()
      .all() as string[];
    for (const table of tables) {
      hash.update(`\u0000table ${table}\u0000`);
      const rows = db.prepare(`SELECT * FROM "${table.replace(/"/g, '""')}" ORDER BY rowid`).raw().iterate();
      for (const row of rows as Iterable<unknown[]>) {
        hash.update(
          JSON.stringify(row, (_k, v) => (Buffer.isBuffer(v) ? `b64:${v.toString('base64')}` : typeof v === 'bigint' ? v.toString() : v)),
        );
        hash.update('\n');
      }
    }
    return hash.digest('hex');
  } finally {
    db.close();
  }
}

/** A consistent single-file copy (WAL folded in) of the database, as bytes. */
function snapshotBytes(path: string): Buffer {
  const out = join(tmpdir(), `toolkit-db-${process.pid}-${Date.now()}.db`);
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    db.prepare('VACUUM INTO ?').run(out);
  } finally {
    db.close();
  }
  try {
    return readFileSync(out);
  } finally {
    rmSync(out, { force: true });
  }
}

export function readState(site: string): SyncState | null {
  const p = statePathFor(site);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf-8'));
  } catch {
    return null;
  }
}

function writeState(site: string, version: number, hash: string) {
  writeFileSync(statePathFor(site), JSON.stringify({ version, contentHash: hash, at: new Date().toISOString() }, null, 2) + '\n');
}

// ── Decisions (pure, tested) ────────────────────────────────────────────────

export type PullPlan =
  | { action: 'none'; reason: string }
  | { action: 'pull'; reason: string }
  | { action: 'refuse'; reason: string };

/** What a pull should do, given the local file's hash (null if none), this machine's sync state and Neon's head. */
export function planPull(local: string | null, state: SyncState | null, remote: RemoteHead | null, force = false): PullPlan {
  if (!remote) return { action: 'refuse', reason: 'Neon has no copy of this site yet. Push it from the machine that has the file.' };
  if (local === null) return { action: 'pull', reason: 'no local file' };
  if (local === remote.contentHash) return { action: 'none', reason: `already the same as Neon's version ${remote.version}` };
  const localChanged = state ? local !== state.contentHash : true;
  if (localChanged && !force) {
    return {
      action: 'refuse',
      reason: state
        ? `the local file has changes since version ${state.version} that Neon does not have. Push them first, or pull with --force to drop them (a backup is kept).`
        : 'this machine never synced, and its file differs from Neon. Push it if it is the newer one, or pull with --force to replace it (a backup is kept).',
    };
  }
  return { action: 'pull', reason: localChanged ? 'forced over local changes' : `Neon is at version ${remote.version}` };
}

export type PushPlan =
  | { action: 'none'; reason: string }
  | { action: 'push'; expectedVersion: number | null; reason: string }
  | { action: 'refuse'; reason: string };

/** What a push should do. expectedVersion is the version Neon must still be at when the write lands (null: no row yet). */
export function planPush(local: string | null, state: SyncState | null, remote: RemoteHead | null, force = false): PushPlan {
  if (local === null) return { action: 'refuse', reason: 'there is no local file to push.' };
  if (!remote) return { action: 'push', expectedVersion: null, reason: 'first copy in Neon' };
  if (local === remote.contentHash) return { action: 'none', reason: `Neon already has this (version ${remote.version})` };
  const remoteMoved = !state || state.version !== remote.version;
  if (remoteMoved && !force) {
    return {
      action: 'refuse',
      reason: `Neon has version ${remote.version} (${remote.updatedBy}, ${remote.updatedAt})${state ? `, newer than the version ${state.version} this machine last synced` : ', and this machine never synced'}. Pull first; if both sides changed, push with --force only after deciding which runs to keep.`,
    };
  }
  return { action: 'push', expectedVersion: remote.version, reason: remoteMoved ? 'forced over a newer Neon copy' : 'local changes' };
}

// ── Neon ────────────────────────────────────────────────────────────────────

type Sql = { query: (text: string, params?: unknown[]) => Promise<unknown> };
let client: ReturnType<typeof neon> | null = null;
let injected: Sql | null = null;
/** Tests only: run every statement through `fn` (a node-postgres pool) instead of Neon's HTTP driver. */
export function useQuery(fn: ((text: string, params?: unknown[]) => Promise<unknown>) | null) {
  injected = fn ? { query: fn } : null;
  tableReady = false;
}
function sql(): Sql {
  if (injected) return injected;
  const url = optional('DATABASE_URL', '');
  if (!url) throw new Error('DATABASE_URL is not set (.env or the environment). It is the same Neon database as the ledger.');
  return (client ??= neon(url));
}

let tableReady = false;
async function ensureTable() {
  if (tableReady) return;
  await sql().query(`create table if not exists site_db (
    site text primary key,
    version integer not null,
    content_hash text not null,
    size integer not null,
    bytes bytea not null,
    updated_at timestamptz not null default now(),
    updated_by text not null
  )`);
  tableReady = true;
}

export async function remoteHead(site: string): Promise<RemoteHead | null> {
  await ensureTable();
  const rows = (await sql().query(
    'select version, content_hash, size, updated_at, updated_by from site_db where site = $1',
    [site],
  )) as Array<Record<string, any>>;
  const r = rows[0];
  if (!r) return null;
  return { version: r.version, contentHash: r.content_hash, size: r.size, updatedAt: new Date(r.updated_at).toISOString(), updatedBy: r.updated_by };
}

const who = () => process.env.LEDGER_BY || `${userInfo().username}@${hostname()}`;

export interface SyncResult {
  site: string;
  action: 'none' | 'pulled' | 'pushed' | 'refused';
  reason: string;
  version?: number;
  backup?: string;
}

export async function pull(site: string, { force = false } = {}): Promise<SyncResult> {
  const path = dbPathFor(site);
  const local = existsSync(path) ? contentHash(path) : null;
  const state = readState(site);
  const remote = await remoteHead(site);
  const plan = planPull(local, state, remote, force);
  if (plan.action === 'refuse') return { site, action: 'refused', reason: plan.reason };
  if (plan.action === 'none') {
    writeState(site, remote!.version, local!);
    return { site, action: 'none', reason: plan.reason, version: remote!.version };
  }

  const rows = (await sql().query("select version, content_hash, encode(bytes, 'base64') as b64 from site_db where site = $1", [
    site,
  ])) as Array<Record<string, any>>;
  const row = rows[0];
  if (!row) return { site, action: 'refused', reason: 'Neon has no copy of this site.' };
  const bytes = Buffer.from(String(row.b64).replace(/\s+/g, ''), 'base64');

  mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${path}.incoming-${process.pid}`;
  writeFileSync(tmp, bytes);
  const got = contentHash(tmp);
  if (got !== row.content_hash) {
    rmSync(tmp, { force: true });
    throw new Error(`The copy downloaded for ${site} does not match Neon's hash; nothing was replaced.`);
  }
  let backup: string | undefined;
  if (existsSync(path)) {
    backup = `${path}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    copyFileSync(path, backup);
  }
  for (const ext of ['-wal', '-shm']) rmSync(`${path}${ext}`, { force: true });
  renameSync(tmp, path);
  writeState(site, row.version, got);
  return { site, action: 'pulled', reason: plan.reason, version: row.version, backup };
}

export async function push(site: string, { force = false } = {}): Promise<SyncResult> {
  const path = dbPathFor(site);
  const local = existsSync(path) ? contentHash(path) : null;
  const state = readState(site);
  const remote = await remoteHead(site);
  const plan = planPush(local, state, remote, force);
  if (plan.action === 'refuse') return { site, action: 'refused', reason: plan.reason };
  if (plan.action === 'none') {
    writeState(site, remote!.version, local!);
    return { site, action: 'none', reason: plan.reason, version: remote!.version };
  }

  const bytes = snapshotBytes(path);
  const hex = bytes.toString('hex');
  const rows = (
    plan.expectedVersion === null
      ? await sql().query(
          `insert into site_db (site, version, content_hash, size, bytes, updated_by)
           values ($1, 1, $2, $3, decode($4, 'hex'), $5) on conflict (site) do nothing returning version`,
          [site, local, bytes.length, hex, who()],
        )
      : await sql().query(
          `update site_db set version = version + 1, content_hash = $2, size = $3, bytes = decode($4, 'hex'),
             updated_at = now(), updated_by = $5
           where site = $1 and version = $6 returning version`,
          [site, local, bytes.length, hex, who(), plan.expectedVersion],
        )
  ) as Array<Record<string, any>>;
  if (!rows[0]) {
    return { site, action: 'refused', reason: 'Neon changed while this push was running. Run push again (it will tell you whether to pull first).' };
  }
  writeState(site, rows[0].version, local!);
  return { site, action: 'pushed', reason: plan.reason, version: rows[0].version };
}

export async function status(site: string) {
  const path = dbPathFor(site);
  const local = existsSync(path) ? contentHash(path) : null;
  const state = readState(site);
  const remote = await remoteHead(site);
  return {
    site,
    local: local ? (state && local === state.contentHash ? `unchanged since version ${state.version}` : state ? `changed since version ${state.version}` : 'never synced') : 'no file',
    neon: remote ? `version ${remote.version}, ${(remote.size / 1024).toFixed(0)} KB, ${remote.updatedBy}, ${remote.updatedAt}` : 'no copy',
    inSync: !!remote && local === remote.contentHash,
  };
}
