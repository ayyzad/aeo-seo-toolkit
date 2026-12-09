import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { getSiteDir } from '../sites/registry.js';

export interface QueueEntry {
  contentType: string;
  clusterRole: 'hub' | 'spoke';
  [key: string]: unknown;
}

export interface PickRecord {
  /** execution (one cluster) or discovery (all clusters) */
  mode: string;
  score: number;
  reasons: string[];
  /** Next-best candidates at pick time, for evaluating the picker later. */
  runnersUp?: Array<{ clusterId: string; keywords: string; score: number }>;
}

export type DoneEntry = QueueEntry & {
  completedAt: string;
  runId: number;
  sanityDocId: string | null;
  /** Why smart-next chose this entry (absent for `next`/legacy completions). */
  pick?: PickRecord;
  /** Slug the publisher produced, when known. */
  slug?: string;
};

/** Two queue entries are the same item when their inputs match. */
export function sameEntry(a: QueueEntry, b: QueueEntry): boolean {
  if (a === b) return true;
  const key = (e: QueueEntry) =>
    JSON.stringify([e.contentType, e.clusterRole, e.keywords ?? null, e.questions ?? null, e.topics ?? null, e.brands ?? null]);
  return key(a) === key(b);
}

/**
 * Queue directory for a given cluster ID.
 * The `queueId` is a cluster ID (e.g., "espresso-basics")
 * or "_standalone" for unclustered articles.
 */
function queueDir(siteId: string, queueId: string): string {
  return resolve(getSiteDir(siteId), 'queues', queueId);
}

function queuePath(siteId: string, queueId: string): string {
  return resolve(queueDir(siteId, queueId), 'queue.json');
}

function donePath(siteId: string, queueId: string): string {
  return resolve(queueDir(siteId, queueId), 'done.json');
}

function ensureDir(siteId: string, queueId: string): void {
  const dir = queueDir(siteId, queueId);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function readQueue(siteId: string, queueId: string): QueueEntry[] {
  const p = queuePath(siteId, queueId);
  if (!existsSync(p)) return [];
  const raw = readFileSync(p, 'utf-8');
  return JSON.parse(raw);
}

function writeQueue(siteId: string, queueId: string, entries: QueueEntry[]): void {
  ensureDir(siteId, queueId);
  writeFileSync(queuePath(siteId, queueId), JSON.stringify(entries, null, 2) + '\n');
}

function readDone(siteId: string, queueId: string): DoneEntry[] {
  const p = donePath(siteId, queueId);
  if (!existsSync(p)) return [];
  const raw = readFileSync(p, 'utf-8');
  return JSON.parse(raw);
}

function writeDone(siteId: string, queueId: string, entries: DoneEntry[]): void {
  ensureDir(siteId, queueId);
  writeFileSync(donePath(siteId, queueId), JSON.stringify(entries, null, 2) + '\n');
}

/**
 * Peek at the next queue entry without removing it.
 * @param siteId - Site identifier
 * @param queueId - Cluster ID or "_standalone"
 */
export function peekNext(siteId: string, queueId: string): QueueEntry | null {
  const entries = readQueue(siteId, queueId);
  return entries[0] ?? null;
}

/**
 * Complete a specific queue entry: remove it (by identity, wherever it sits)
 * and append it to done. smart-next scores the first five entries and runs
 * the best one; completing "the head" instead moved the wrong item to done
 * and left the produced one queued to be produced again.
 */
export function completeEntry(
  siteId: string,
  queueId: string,
  entry: QueueEntry,
  runId: number,
  sanityDocId: string | null,
  extra: { pick?: PickRecord; slug?: string } = {},
): boolean {
  const entries = readQueue(siteId, queueId);
  const idx = entries.findIndex((e) => sameEntry(e, entry));
  if (idx === -1) return false;
  const [completed] = entries.splice(idx, 1);
  writeQueue(siteId, queueId, entries);

  const done = readDone(siteId, queueId);
  done.push({
    ...completed,
    completedAt: new Date().toISOString(),
    runId,
    sanityDocId,
    ...(extra.pick ? { pick: extra.pick } : {}),
    ...(extra.slug ? { slug: extra.slug } : {}),
  });
  writeDone(siteId, queueId, done);
  return true;
}

/**
 * Attach the Sanity doc to the done entry for a run. A run now leaves the queue
 * when its draft goes to the drafts folder and publishes later, after the human
 * rewrite, so the doc id arrives after the entry was marked done.
 */
export function recordPublishedDoc(siteId: string, runId: number, sanityDocId: string): boolean {
  for (const queueId of listQueueIds(siteId)) {
    const done = readDone(siteId, queueId);
    const entry = done.find((e) => e.runId === runId);
    if (!entry) continue;
    entry.sanityDocId = sanityDocId;
    writeDone(siteId, queueId, done);
    return true;
  }
  return false;
}

/**
 * Complete the head entry. Prefer completeEntry() when you know which entry ran.
 */
export function completeNext(siteId: string, queueId: string, runId: number, sanityDocId: string | null): void {
  const head = readQueue(siteId, queueId)[0];
  if (!head) return;
  completeEntry(siteId, queueId, head, runId, sanityDocId);
}

/**
 * List all pending entries in a queue.
 * @param siteId - Site identifier
 * @param queueId - Cluster ID or "_standalone"
 */
export function listQueue(siteId: string, queueId: string): QueueEntry[] {
  return readQueue(siteId, queueId);
}

/**
 * List all completed entries in a queue.
 * @param siteId - Site identifier
 * @param queueId - Cluster ID or "_standalone"
 */
export function listDone(siteId: string, queueId: string): DoneEntry[] {
  return readDone(siteId, queueId);
}

/**
 * List all queue IDs (cluster directories) that exist on disk for a site,
 * e.g. "espresso-basics", "_standalone".
 */
export function listQueueIds(siteId: string): string[] {
  const dir = resolve(getSiteDir(siteId), 'queues');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

/**
 * Add an entry to a queue.
 * @param siteId - Site identifier
 * @param queueId - Cluster ID or "_standalone"
 * @param entry - Queue entry (must include contentType and clusterRole)
 */
export function addToQueue(siteId: string, queueId: string, entry: QueueEntry): void {
  const entries = readQueue(siteId, queueId);
  entries.push(entry);
  writeQueue(siteId, queueId, entries);
}
