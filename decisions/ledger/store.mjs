// Where the action ledger lives: Postgres (Neon), not a file in the repo, so recording work never
// needs a commit and works the same from a laptop, a cloud session or a scheduled task.
// Schema: schema.sql (`npm run ledger -- db-init`).
//
// loadLedger(site) returns the same { version, site, actions } object the file held, and remembers
// each action's rev; saveLedger(ledger) writes only the actions that changed, removes the ones that
// are gone, and logs each change with its before and after in ledger_changes. All in one call: if
// another run changed one of those actions after this one loaded it, nothing is written and it
// throws, so re-run the command.
//
// The URL comes from DATABASE_URL in the environment, else from the toolkit's .env (or --env <file>,
// which is how a worktree points at the main checkout's .env).

import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { userInfo } from "node:os";
import { neon } from "@neondatabase/serverless";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

function databaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const i = process.argv.indexOf("--env");
  const file = i > -1 ? process.argv[i + 1] : join(ROOT, ".env");
  if (existsSync(file)) {
    const line = readFileSync(file, "utf8").split("\n").find((l) => l.startsWith("DATABASE_URL="));
    if (line) return line.slice("DATABASE_URL=".length).trim().replace(/^["']|["']$/g, "");
  }
  throw new Error(`DATABASE_URL is not set and not in ${file}. Add it to .env (a Neon connection string; see docs/neon.md), or pass --env <path to a .env>.`);
}

let client;
let injected = null;
const sql = () => injected ?? (client ??= neon(databaseUrl()));
/** Tests only: run every statement through `fn(text, params)` (a node-postgres pool) instead of Neon's HTTP driver. */
export function useQuery(fn) {
  injected = fn ? { query: fn } : null;
}
/** One statement against the same database, for code that keeps its own table in it. */
export const query = (text, params) => sql().query(text, params);

// Key order differs between JS objects and jsonb, so changes are compared on sorted keys.
export const stable = (v) =>
  Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}` : JSON.stringify(v ?? null);

const loaded = new WeakMap(); // ledger object → Map(id → { rev, json })

export async function loadLedger(site) {
  if (!site) throw new Error("loadLedger needs a site id");
  const rows = await sql().query("select id, rev, doc from ledger_actions where site = $1 order by created, id", [site]);
  const ledger = { version: 1, site, actions: rows.map((r) => r.doc) };
  loaded.set(ledger, new Map(rows.map((r) => [r.id, { rev: r.rev, json: stable(r.doc) }])));
  return ledger;
}

/** Writes what changed since loadLedger. Returns { inserted, updated, deleted }. */
export async function saveLedger(ledger, { by, command } = {}) {
  const site = ledger.site;
  const before = loaded.get(ledger);
  if (!site || !before) throw new Error("saveLedger needs a ledger that came from loadLedger");
  const seen = new Set();
  for (const a of ledger.actions) {
    if (!a.id) throw new Error(`an action has no id: ${a.title ?? JSON.stringify(a).slice(0, 80)}`);
    if (seen.has(a.id)) throw new Error(`two actions share the id ${a.id}`);
    seen.add(a.id);
  }
  const upserts = [];
  for (const a of ledger.actions) {
    const was = before.get(a.id);
    const json = stable(a);
    if (!was) upserts.push({ id: a.id, rev: null, doc: a, json });
    else if (was.json !== json) upserts.push({ id: a.id, rev: was.rev, doc: a, json });
  }
  const deletes = [...before].filter(([id]) => !seen.has(id)).map(([id, { rev }]) => ({ id, rev }));
  if (!upserts.length && !deletes.length) return { inserted: 0, updated: 0, deleted: 0 };
  const who = by ?? process.env.LEDGER_BY ?? userInfo().username;
  const cmd = command ?? (process.argv.slice(2).find((x) => !x.startsWith("--")) || null);
  let result;
  try {
    [{ ledger_save: result }] = await sql().query("select ledger_save($1, $2::jsonb, $3::jsonb, $4, $5)", [
      site,
      JSON.stringify(upserts.map(({ id, rev, doc }) => ({ id, rev, doc }))),
      JSON.stringify(deletes),
      who,
      cmd,
    ]);
  } catch (e) {
    if (e?.code === "40001") throw new Error(`${e.message}. Nothing was saved; run the command again.`);
    throw e;
  }
  for (const { id } of deletes) before.delete(id);
  for (const { id, rev, json } of upserts) before.set(id, { rev: rev == null ? 1 : rev + 1, json });
  return result;
}

/** The tactic track record `learn` wrote (what learnings.json held), or null. */
export async function loadLearnings(site) {
  const rows = await sql().query("select doc from ledger_learnings where site = $1", [site]);
  return rows[0]?.doc ?? null;
}

export async function saveLearnings(site, doc, md) {
  await sql().query(
    "insert into ledger_learnings (site, doc, md) values ($1, $2::jsonb, $3) on conflict (site) do update set doc = excluded.doc, md = excluded.md, updated_at = now()",
    [site, JSON.stringify(doc), md ?? null],
  );
}

/** Every recorded change to one action, oldest first. */
export async function actionHistory(site, id) {
  return sql().query("select seq, at, by, command, op, before, after from ledger_changes where site = $1 and action_id = $2 order by seq", [site, id]);
}

/** Applies the ledger's schema.sql (idempotent). */
export const initSchema = () => applySchema(join(ROOT, "decisions/ledger/schema.sql"));

export async function applySchema(file) {
  const text = readFileSync(file, "utf8");
  // The HTTP driver takes one statement per call: split on ";" at line ends, keeping the $$ function body whole.
  const parts = [];
  let buf = "";
  let inBody = false;
  for (const line of text.split("\n")) {
    if (/^\s*--/.test(line) && !inBody) continue;
    buf += line + "\n";
    if ((line.match(/\$\$/g) ?? []).length % 2) inBody = !inBody;
    if (!inBody && /;\s*$/.test(line)) parts.push(buf.trim()), (buf = "");
  }
  if (buf.trim()) parts.push(buf.trim());
  for (const p of parts) await sql().query(p);
  return parts.length;
}

/** The readable notes `learn` wrote beside the track record (what learnings.md held), or null. */
export async function loadLearningsMarkdown(site) {
  const rows = await sql().query("select md from ledger_learnings where site = $1", [site]);
  return rows[0]?.md ?? null;
}
