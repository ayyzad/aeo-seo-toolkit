import Database from 'better-sqlite3';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contentHash, planPull, planPush, type RemoteHead, type SyncState } from '../../db-sync.js';

const remote = (version: number, contentHash: string): RemoteHead => ({ version, contentHash, size: 1, updatedAt: '2026-12-14T00:00:00Z', updatedBy: 'mac' });
const state = (version: number, contentHash: string): SyncState => ({ version, contentHash, at: '2026-12-14T00:00:00Z' });

describe('planPull', () => {
  it('pulls onto a fresh clone, and does nothing when already the same', () => {
    expect(planPull(null, null, remote(3, 'r')).action).toBe('pull');
    expect(planPull('r', state(2, 'x'), remote(3, 'r')).action).toBe('none');
  });
  it('pulls when only Neon moved', () => {
    expect(planPull('a', state(2, 'a'), remote(3, 'r')).action).toBe('pull');
  });
  it('refuses to drop local changes unless forced', () => {
    expect(planPull('b', state(2, 'a'), remote(3, 'r')).action).toBe('refuse');
    expect(planPull('b', null, remote(3, 'r')).action).toBe('refuse');
    expect(planPull('b', state(2, 'a'), remote(3, 'r'), true).action).toBe('pull');
  });
  it('refuses when Neon has nothing', () => {
    expect(planPull('a', null, null).action).toBe('refuse');
  });
});

describe('planPush', () => {
  it('creates the first copy and skips an identical one', () => {
    expect(planPush('a', null, null)).toMatchObject({ action: 'push', expectedVersion: null });
    expect(planPush('r', state(1, 'x'), remote(4, 'r')).action).toBe('none');
  });
  it('pushes local changes on top of the version this machine synced', () => {
    expect(planPush('b', state(3, 'a'), remote(3, 'a'))).toMatchObject({ action: 'push', expectedVersion: 3 });
  });
  it('refuses when Neon moved since this machine synced, unless forced', () => {
    expect(planPush('b', state(2, 'a'), remote(3, 'r')).action).toBe('refuse');
    expect(planPush('b', null, remote(3, 'r')).action).toBe('refuse');
    expect(planPush('b', state(2, 'a'), remote(3, 'r'), true)).toMatchObject({ action: 'push', expectedVersion: 3 });
  });
  it('refuses with no local file', () => {
    expect(planPush(null, null, remote(1, 'r')).action).toBe('refuse');
  });
});

describe('contentHash', () => {
  it('follows the rows, not the file header', () => {
    const dir = mkdtempSync(join(tmpdir(), 'db-sync-'));
    const a = join(dir, 'a.db');
    const db = new Database(a);
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT, b BLOB); INSERT INTO t (v, b) VALUES ('x', x'0102')");
    db.close();
    const before = contentHash(a);

    const copy = join(dir, 'b.db');
    const src = new Database(a);
    src.prepare('VACUUM INTO ?').run(copy);
    src.close();
    const wal = new Database(copy);
    wal.pragma('journal_mode = WAL');
    wal.close();
    expect(contentHash(copy)).toBe(before);

    const edit = new Database(a);
    edit.prepare("UPDATE t SET v = 'y'").run();
    edit.close();
    expect(contentHash(a)).not.toBe(before);
  });
});
