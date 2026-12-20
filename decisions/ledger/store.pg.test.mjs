// Against a real Postgres: the ledger store, the run-data sync and the pipeline-database sync.
// Runs only when TEST_DATABASE_URL points at a throwaway database (it creates and drops tables there):
//   TEST_DATABASE_URL=postgres://user:pass@127.0.0.1/toolkit_test npm test
// Neon's HTTP driver cannot reach a local server, so each store is given a node-postgres pool instead.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

let pool;
const query = (text, params) => pool.query(text, params).then((r) => r.rows);

d("Postgres stores", () => {
  let store;
  beforeAll(async () => {
    const pg = (await import("pg")).default;
    pool = new pg.Pool({ connectionString: url, max: 4 });
    await query("drop table if exists ledger_actions, ledger_changes, ledger_learnings, site_files, site_db cascade");
    await query("drop function if exists ledger_save(text, jsonb, jsonb, text, text)");
    store = await import("./store.mjs");
    store.useQuery(query);
  });
  afterAll(async () => {
    store?.useQuery(null);
    await pool?.end();
  });

  describe("ledger", () => {
    it("applies the schema twice without error", async () => {
      expect(await store.initSchema()).toBeGreaterThan(3);
      expect(await store.initSchema()).toBeGreaterThan(3);
    });

    it("saves only what changed, logs each change, and refuses a stale save", async () => {
      const a = await store.loadLedger("demo");
      expect(a.actions).toEqual([]);
      a.actions.push({ id: "a-1", kind: "page_edit", tactic: "faq-entry", title: "Add a warranty FAQ", status: "suggested", createdAt: "2026-12-01" });
      a.actions.push({ id: "a-2", kind: "outreach", tactic: "list-row-pitch", title: "Pitch a list", status: "suggested", createdAt: "2026-12-02" });
      expect(await store.saveLedger(a, { by: "test", command: "seed" })).toEqual({ inserted: 2, updated: 0, deleted: 0 });
      expect(await store.saveLedger(a)).toEqual({ inserted: 0, updated: 0, deleted: 0 });

      // Two runs load the same ledger; the first to save wins, the second is refused and writes nothing.
      const first = await store.loadLedger("demo");
      const second = await store.loadLedger("demo");
      first.actions[0].status = "done";
      second.actions[0].status = "dismissed";
      second.actions.push({ id: "a-3", kind: "meta", tactic: "title-rewrite", title: "Retitle", status: "suggested", createdAt: "2026-12-03" });
      expect(await store.saveLedger(first, { by: "one", command: "mark" })).toEqual({ inserted: 0, updated: 1, deleted: 0 });
      await expect(store.saveLedger(second, { by: "two", command: "mark" })).rejects.toThrow(/run the command again/);
      const now = await store.loadLedger("demo");
      expect(now.actions.map((x) => [x.id, x.status])).toEqual([["a-1", "done"], ["a-2", "suggested"]]);

      // Removing an action is a logged delete; the history keeps before and after.
      now.actions = now.actions.filter((x) => x.id !== "a-2");
      expect(await store.saveLedger(now, { by: "one", command: "migrate" })).toEqual({ inserted: 0, updated: 0, deleted: 1 });
      const h = await store.actionHistory("demo", "a-1");
      expect(h.map((r) => [r.op, r.by, r.after?.status])).toEqual([["insert", "test", "suggested"], ["update", "one", "done"]]);
      expect((await store.actionHistory("demo", "a-2")).map((r) => r.op)).toEqual(["insert", "delete"]);
      // Sites never see each other's actions.
      expect((await store.loadLedger("other")).actions).toEqual([]);
    });

    it("keeps the track record and its notes per site", async () => {
      expect(await store.loadLearnings("demo")).toBeNull();
      await store.saveLearnings("demo", { tactics: [{ tactic: "faq-entry", worked: 1, no_effect: 0, worse: 0 }] }, "# Notes\n");
      await store.saveLearnings("demo", { tactics: [{ tactic: "faq-entry", worked: 2, no_effect: 0, worse: 0 }] }, "# Notes 2\n");
      expect((await store.loadLearnings("demo")).tactics[0].worked).toBe(2);
      expect(await store.loadLearningsMarkdown("demo")).toBe("# Notes 2\n");
    });
  });

  describe("run data (site_files)", () => {
    const mk = () => {
      const root = mkdtempSync(join(tmpdir(), "site-data-pg-"));
      const site = join(root, "sites", "demo");
      mkdirSync(join(site, "seo-snapshots"), { recursive: true });
      mkdirSync(join(site, "aeo-runs", "2026-12-01"), { recursive: true });
      writeFileSync(join(site, "site.config.ts"), "export default {}");
      return { root, site };
    };

    it("pushes from one clone, pulls into a fresh one, and names a file changed on both sides", async () => {
      const sd = await import("../../shared/site-data.ts");
      const a = mk();
      writeFileSync(join(a.site, "seo-snapshots", "2026-12-01.json"), '{"clicks":1}');
      writeFileSync(join(a.site, "seo-snapshots", "latest.json"), "{}");
      writeFileSync(join(a.site, "aeo-runs", "2026-12-01", "answers.jsonl.gz"), Buffer.from([0x1f, 0x8b, 1, 2, 3]));
      writeFileSync(join(a.site, "brand-kit.json"), "{}");
      const pushed = await sd.push("demo", { root: a.root, query });
      expect(pushed.wrote.sort()).toEqual(["aeo-runs/2026-12-01/answers.jsonl.gz", "seo-snapshots/2026-12-01.json", "seo-snapshots/latest.json"]);

      const b = mk();
      const pulled = await sd.pull("demo", { root: b.root, query });
      expect(pulled.wrote.length).toBe(3);
      expect(readFileSync(join(b.site, "seo-snapshots", "2026-12-01.json"), "utf8")).toBe('{"clicks":1}');
      expect([...readFileSync(join(b.site, "aeo-runs", "2026-12-01", "answers.jsonl.gz"))]).toEqual([0x1f, 0x8b, 1, 2, 3]);
      expect(existsSync(join(b.site, "seo-snapshots", "latest.json"))).toBe(true);
      expect(existsSync(join(b.site, "brand-kit.json"))).toBe(false);

      // b changes the file and pushes; a changed it too: a's push is refused, a's pull leaves a's copy alone.
      writeFileSync(join(b.site, "seo-snapshots", "2026-12-01.json"), '{"clicks":2}');
      expect((await sd.push("demo", { root: b.root, query })).wrote).toEqual(["seo-snapshots/2026-12-01.json"]);
      writeFileSync(join(a.site, "seo-snapshots", "2026-12-01.json"), '{"clicks":3}');
      expect((await sd.push("demo", { root: a.root, query })).conflicts).toEqual(["seo-snapshots/2026-12-01.json"]);
      expect((await sd.pull("demo", { root: a.root, query })).conflicts).toEqual(["seo-snapshots/2026-12-01.json"]);
      expect(readFileSync(join(a.site, "seo-snapshots", "2026-12-01.json"), "utf8")).toBe('{"clicks":3}');
      const s = await sd.status("demo", { root: a.root, query });
      expect(s.conflict).toBe(1);
      // --force on pull takes Neon's copy.
      await sd.pull("demo", { root: a.root, query, force: true });
      expect(readFileSync(join(a.site, "seo-snapshots", "2026-12-01.json"), "utf8")).toBe('{"clicks":2}');
      expect((await sd.status("demo", { root: a.root, query })).same).toBe(3);
      for (const x of [a, b]) rmSync(x.root, { recursive: true, force: true });
    });
  });

  describe("pipeline database (site_db)", () => {
    it("pushes a SQLite file, pulls it elsewhere, and refuses to drop unpushed local changes", async () => {
      const Database = (await import("better-sqlite3")).default;
      const dbSync = await import("../../shared/db-sync.ts");
      dbSync.useQuery(query);
      const site = `pg-test-${process.pid}`;
      const path = dbSync.dbPathFor(site);
      mkdirSync(join(path, ".."), { recursive: true });
      const cleanup = () => {
        for (const f of [path, `${path}.sync.json`, `${path}-wal`, `${path}-shm`]) rmSync(f, { force: true });
      };
      cleanup();
      try {
        const db = new Database(path);
        db.exec("create table runs (id integer primary key, title text); insert into runs (title) values ('first')");
        db.close();
        expect((await dbSync.push(site)).action).toBe("pushed");
        expect((await dbSync.push(site)).action).toBe("none");

        // A fresh machine: no local file, no sync state.
        for (const f of [path, `${path}.sync.json`]) rmSync(f, { force: true });
        expect((await dbSync.pull(site)).action).toBe("pulled");
        const back = new Database(path, { readonly: true });
        expect(back.prepare("select title from runs").pluck().all()).toEqual(["first"]);
        back.close();

        const w = new Database(path);
        w.exec("insert into runs (title) values ('second')");
        w.close();
        expect((await dbSync.pull(site)).action).toBe("refused");
        expect((await dbSync.push(site)).action).toBe("pushed");
      } finally {
        cleanup();
        dbSync.useQuery(null);
        await query("delete from site_db where site = $1", [site]);
      }
    });
  });
});
