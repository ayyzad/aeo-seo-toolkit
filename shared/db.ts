import Database from 'better-sqlite3';
import { mkdirSync } from 'fs';
import { resolve } from 'path';
import type { PipelineRun, ArticleData, StageName, AeoIntel } from './pipeline/types.js';

export const DATA_DIR = resolve(process.cwd(), 'data');

const _cache = new Map<string, Database.Database>();

/** JSON.parse that never throws — returns null on empty or corrupt input. */
function safeParse(text: string | null | undefined): any {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function getDb(siteId: string): Database.Database {
  const cached = _cache.get(siteId);
  if (cached) return cached;

  mkdirSync(DATA_DIR, { recursive: true });

  const dbPath = resolve(DATA_DIR, `${siteId}.db`);
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  initSchema(db);
  _cache.set(siteId, db);
  return db;
}

function initSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pipeline_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      site TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL,
      keywords TEXT,
      questions TEXT,
      products TEXT,
      brands TEXT,
      topics TEXT,
      author TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      last_completed_stage TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS serp_cache (
      query TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS scrape_cache (
      url TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS articles (
      run_id INTEGER PRIMARY KEY REFERENCES pipeline_runs(id),
      brief TEXT,
      article_markdown TEXT,
      faq TEXT,
      sanity_doc_id TEXT
    );
  `);

  // Add site column if missing (migrated DBs won't have it)
  const runCols = db.pragma('table_info(pipeline_runs)') as Array<{ name: string }>;
  if (!runCols.some((c) => c.name === 'site')) {
    db.exec(`ALTER TABLE pipeline_runs ADD COLUMN site TEXT NOT NULL DEFAULT ''`);
  }

  // Add braindump columns to articles if missing
  const articleCols = db.pragma('table_info(articles)') as Array<{ name: string }>;
  if (!articleCols.some((c) => c.name === 'braindump')) {
    db.exec(`ALTER TABLE articles ADD COLUMN braindump TEXT`);
  }
  if (!articleCols.some((c) => c.name === 'braindump_angle')) {
    db.exec(`ALTER TABLE articles ADD COLUMN braindump_angle TEXT`);
  }
  if (!articleCols.some((c) => c.name === 'claims_to_verify')) {
    db.exec(`ALTER TABLE articles ADD COLUMN claims_to_verify TEXT`);
  }
  if (!articleCols.some((c) => c.name === 'research_data')) {
    db.exec(`ALTER TABLE articles ADD COLUMN research_data TEXT`);
  }
  if (!articleCols.some((c) => c.name === 'verify_report')) {
    db.exec(`ALTER TABLE articles ADD COLUMN verify_report TEXT`);
  }
  if (!articleCols.some((c) => c.name === 'draft_path')) {
    db.exec(`ALTER TABLE articles ADD COLUMN draft_path TEXT`);
  }
  if (!articleCols.some((c) => c.name === 'draft_markdown')) {
    db.exec(`ALTER TABLE articles ADD COLUMN draft_markdown TEXT`);
  }

  // Per-call LLM usage: the only way to know what an article cost.
  db.exec(`
    CREATE TABLE IF NOT EXISTS llm_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER,
      stage TEXT,
      model TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_llm_usage_run ON llm_usage(run_id);
  `);

  // Add cluster columns to pipeline_runs if missing
  const runCols2 = db.pragma('table_info(pipeline_runs)') as Array<{ name: string }>;
  if (!runCols2.some((c) => c.name === 'cluster_id')) {
    db.exec(`ALTER TABLE pipeline_runs ADD COLUMN cluster_id TEXT`);
  }
  if (!runCols2.some((c) => c.name === 'cluster_role')) {
    db.exec(`ALTER TABLE pipeline_runs ADD COLUMN cluster_role TEXT NOT NULL DEFAULT 'standalone'`);
  }
  if (!runCols2.some((c) => c.name === 'aeo_intel')) {
    db.exec(`ALTER TABLE pipeline_runs ADD COLUMN aeo_intel TEXT`);
  }
}

// Pipeline runs
export function createRun(siteId: string, opts: {
  type: string;
  keywords?: string;
  questions?: string;
  products?: string[];
  brands?: string[];
  topics?: string;
  author: string;
  clusterId?: string;
  clusterRole?: string;
  aeoIntel?: AeoIntel | null;
}): PipelineRun {
  const db = getDb(siteId);
  const result = db.prepare(`
    INSERT INTO pipeline_runs (site, type, keywords, questions, products, brands, topics, author, cluster_id, cluster_role, aeo_intel)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    siteId,
    opts.type,
    opts.keywords || null,
    opts.questions || null,
    opts.products?.join(',') || null,
    opts.brands?.join(',') || null,
    opts.topics || null,
    opts.author,
    opts.clusterId || null,
    opts.clusterRole || 'standalone',
    opts.aeoIntel ? JSON.stringify(opts.aeoIntel) : null
  );
  return getRun(siteId, Number(result.lastInsertRowid))!;
}

function rowToRun(row: any): PipelineRun {
  return {
    id: row.id,
    site: row.site || '',
    type: row.type,
    keywords: row.keywords,
    questions: row.questions,
    products: row.products,
    brands: row.brands,
    topics: row.topics,
    clusterId: row.cluster_id || null,
    clusterRole: row.cluster_role || 'standalone',
    author: row.author,
    status: row.status,
    lastCompletedStage: row.last_completed_stage,
    errorMessage: row.error_message,
    aeoIntel: safeParse(row.aeo_intel),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getRun(siteId: string, id: number): PipelineRun | null {
  const row = getDb(siteId).prepare('SELECT * FROM pipeline_runs WHERE id = ?').get(id) as any;
  return row ? rowToRun(row) : null;
}

export function updateRunStage(siteId: string, id: number, stage: StageName) {
  getDb(siteId).prepare(`
    UPDATE pipeline_runs SET last_completed_stage = ?, updated_at = datetime('now') WHERE id = ?
  `).run(stage, id);
}

export function updateRunStatus(siteId: string, id: number, status: string, errorMessage?: string) {
  getDb(siteId).prepare(`
    UPDATE pipeline_runs SET status = ?, error_message = ?, updated_at = datetime('now') WHERE id = ?
  `).run(status, errorMessage || null, id);
}

export function listRuns(siteId: string): PipelineRun[] {
  const rows = getDb(siteId).prepare('SELECT * FROM pipeline_runs ORDER BY id DESC LIMIT 50').all() as any[];
  return rows.map(rowToRun);
}

/** Every run whose draft file is waiting for a human rewrite, oldest first. */
export function listRunsAwaitingRewrite(siteId: string): PipelineRun[] {
  const rows = getDb(siteId)
    .prepare(`SELECT * FROM pipeline_runs WHERE status = 'awaiting-rewrite' ORDER BY id ASC`)
    .all() as any[];
  return rows.map(rowToRun);
}

// Articles
export function getArticle(siteId: string, runId: number): ArticleData {
  const db = getDb(siteId);
  let row = db.prepare('SELECT * FROM articles WHERE run_id = ?').get(runId) as any;
  if (!row) {
    db.prepare('INSERT INTO articles (run_id) VALUES (?)').run(runId);
    row = db.prepare('SELECT * FROM articles WHERE run_id = ?').get(runId) as any;
  }
  return {
    runId: row.run_id,
    brief: safeParse(row.brief),
    articleMarkdown: row.article_markdown,
    researchData: safeParse(row.research_data),
    faq: safeParse(row.faq),
    sanityDocId: row.sanity_doc_id,
    braindump: row.braindump || null,
    braindumpAngle: row.braindump_angle || null,
    claimsToVerify: safeParse(row.claims_to_verify),
    verifyReport: safeParse(row.verify_report),
    draftPath: row.draft_path || null,
    draftMarkdown: row.draft_markdown || null,
  };
}

export function updateArticle(siteId: string, runId: number, updates: Partial<ArticleData>) {
  const db = getDb(siteId);
  // Ensure row exists
  getArticle(siteId, runId);

  const fields: string[] = [];
  const values: any[] = [];

  if (updates.brief !== undefined) {
    fields.push('brief = ?');
    values.push(JSON.stringify(updates.brief));
  }
  if (updates.articleMarkdown !== undefined) {
    fields.push('article_markdown = ?');
    values.push(updates.articleMarkdown);
  }
  if (updates.faq !== undefined) {
    fields.push('faq = ?');
    values.push(JSON.stringify(updates.faq));
  }
  if (updates.sanityDocId !== undefined) {
    fields.push('sanity_doc_id = ?');
    values.push(updates.sanityDocId);
  }
  if (updates.braindump !== undefined) {
    fields.push('braindump = ?');
    values.push(updates.braindump);
  }
  if (updates.braindumpAngle !== undefined) {
    fields.push('braindump_angle = ?');
    values.push(updates.braindumpAngle);
  }
  if (updates.researchData !== undefined) {
    fields.push('research_data = ?');
    values.push(JSON.stringify(updates.researchData));
  }
  if (updates.claimsToVerify !== undefined) {
    fields.push('claims_to_verify = ?');
    values.push(JSON.stringify(updates.claimsToVerify));
  }
  if (updates.verifyReport !== undefined) {
    fields.push('verify_report = ?');
    values.push(JSON.stringify(updates.verifyReport));
  }
  if (updates.draftPath !== undefined) {
    fields.push('draft_path = ?');
    values.push(updates.draftPath);
  }
  if (updates.draftMarkdown !== undefined) {
    fields.push('draft_markdown = ?');
    values.push(updates.draftMarkdown);
  }

  if (fields.length > 0) {
    values.push(runId);
    db.prepare(`UPDATE articles SET ${fields.join(', ')} WHERE run_id = ?`).run(...values);
  }
}

// SERP Cache (24h TTL). `variant` namespaces the key so news and web results
// for the same query string don't collide.
export function getCachedSerp(siteId: string, query: string, variant?: string): any | null {
  const key = variant ? `${variant}::${query}` : query;
  const row = getDb(siteId).prepare(`
    SELECT data FROM serp_cache
    WHERE query = ? AND created_at > datetime('now', '-24 hours')
  `).get(key) as any;
  return row ? safeParse(row.data) : null;
}

export function setCachedSerp(siteId: string, query: string, data: any, variant?: string) {
  const key = variant ? `${variant}::${query}` : query;
  getDb(siteId).prepare(`
    INSERT OR REPLACE INTO serp_cache (query, data, created_at) VALUES (?, ?, datetime('now'))
  `).run(key, JSON.stringify(data));
}

// Scrape Cache (7d TTL)
export function getCachedScrape(siteId: string, url: string): any | null {
  const row = getDb(siteId).prepare(`
    SELECT data FROM scrape_cache
    WHERE url = ? AND created_at > datetime('now', '-7 days')
  `).get(url) as any;
  return row ? safeParse(row.data) : null;
}

export function setCachedScrape(siteId: string, url: string, data: any) {
  getDb(siteId).prepare(`
    INSERT OR REPLACE INTO scrape_cache (url, data, created_at) VALUES (?, ?, datetime('now'))
  `).run(url, JSON.stringify(data));
}

// LLM usage ledger ----------------------------------------------------------

export interface LlmUsageRow {
  runId: number | null;
  stage: string | null;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
}

export function recordLlmUsage(siteId: string, row: LlmUsageRow): void {
  getDb(siteId)
    .prepare(
      `INSERT INTO llm_usage (run_id, stage, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(row.runId, row.stage, row.model, row.inputTokens, row.outputTokens, row.cacheReadTokens, row.cacheWriteTokens, row.costUsd);
}

export function getRunUsage(siteId: string, runId: number): { calls: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; costUsd: number; byStage: Record<string, number> } {
  const db = getDb(siteId);
  const totals = db
    .prepare(
      `SELECT COUNT(*) calls, COALESCE(SUM(input_tokens),0) inputTokens, COALESCE(SUM(output_tokens),0) outputTokens,
              COALESCE(SUM(cache_read_tokens),0) cacheReadTokens, COALESCE(SUM(cost_usd),0) costUsd
       FROM llm_usage WHERE run_id = ?`,
    )
    .get(runId) as any;
  const byStage: Record<string, number> = {};
  for (const r of db.prepare(`SELECT stage, SUM(cost_usd) cost FROM llm_usage WHERE run_id = ? GROUP BY stage`).all(runId) as any[]) {
    byStage[r.stage ?? 'unknown'] = Number(r.cost) || 0;
  }
  return { calls: totals.calls, inputTokens: totals.inputTokens, outputTokens: totals.outputTokens, cacheReadTokens: totals.cacheReadTokens, costUsd: totals.costUsd, byStage };
}
