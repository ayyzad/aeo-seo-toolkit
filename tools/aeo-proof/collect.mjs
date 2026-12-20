#!/usr/bin/env node
// Collect what the AI assistants actually answer, through Firecrawl's library (the Cloro
// provider reads the consumer apps: ChatGPT, Gemini, Google AI Mode, Copilot, Google AI Overviews).
// Keeps everything: the answer text, every source with its position, label and snippet, and the
// inline citation pills that tie a sentence to a source. 5 Firecrawl credits per answer.
//
//   npx tsx tools/aeo-proof/collect.mjs --site <id> [--prompts <file.json>] [--engines chatgpt,gemini,...] [--limit n]
// Prompts default to the site's aeo-curated-queries.json. A custom file is [{ "id": "...", "text": "..." }].
// Perplexity is not on Cloro; with PERPLEXITY_API_KEY set it is asked through Perplexity's own API
// (about $0.004 an answer). Its writing model is not the app's own, so read it as Perplexity's
// retrieval and citations, not a copy of the consumer answer.
// Writes sites/<id>/aeo-runs/<date>/answers.jsonl.gz and run.json (a rerun merges into the day's file).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { join } from "node:path";
import { ENGINE, ENV, arg, cloro, firecrawlCredits, flag, pool } from "./lib.mjs";

const site = arg("site");
if (!site || !/^[a-z0-9][a-z0-9-]*$/.test(site)) { console.error("usage: collect.mjs --site <id> [--prompts <file>] [--engines a,b] [--limit n]"); process.exit(2); }
const dryRun = flag("dry-run");
if (!ENV.FIRECRAWL_API_KEY && !dryRun) { console.error("FIRECRAWL_API_KEY is not set. Collecting answers goes through Firecrawl; without it use `aeo-monitor` (direct engine APIs)."); process.exit(2); }

const promptsFile = arg("prompts");
const limit = Number(arg("limit", "0"));
if (!Number.isInteger(limit) || limit < 0) { console.error("--limit must be a whole number"); process.exit(2); }
const prompts = promptsFile
  ? JSON.parse(readFileSync(promptsFile, "utf8")).slice(0, limit || undefined)
  : starter(JSON.parse(readFileSync(join(ENGINE, "sites", site, "aeo-curated-queries.json"), "utf8")).prompts, limit).map((p) => ({ id: p.id, text: p.question }));

/** --limit n, a starter scan: n questions taken in turn from each kind (branded, competitor, unbranded), so a small run still tests every part of the analysis. */
function starter(list, n) {
  if (!n || n >= list.length) return list;
  const groups = Object.values(Object.groupBy(list, (p) => p.brandAxis ?? "other"));
  const out = [];
  for (let i = 0; out.length < n; i++) for (const g of groups) if (g[i] && out.length < n) out.push(g[i]);
  return out;
}

const ENGINES = {
  chatgpt: (p) => ({ capability: "answers/chatgpt", options: { prompt: p, country: "US" } }),
  gemini: (p) => ({ capability: "answers/gemini", options: { prompt: p, country: "US" } }),
  google_ai_mode: (p) => ({ capability: "answers/ai-mode", options: { prompt: p, gl: "US", hl: "en" } }),
  copilot: (p) => ({ capability: "answers/bing-ai-mode", options: { prompt: p, country: "US" } }),
  google_ai_overview: (p) => ({ capability: "search/google", options: { query: p, gl: "US", hl: "en", include: { aioverview: true } } }),
};
const PERPLEXITY = "perplexity";
const engines = (arg("engines") ?? [...Object.keys(ENGINES), ...(ENV.PERPLEXITY_API_KEY ? [PERPLEXITY] : [])].join(",")).split(",");
const unknown = engines.filter((e) => e !== PERPLEXITY && !ENGINES[e]);
if (unknown.length) { console.error(`unknown engine(s): ${unknown.join(", ")}. Known: ${[...Object.keys(ENGINES), PERPLEXITY].join(", ")}`); process.exit(2); }

const jobs = prompts.flatMap((p) => engines.filter((e) => e !== PERPLEXITY).map((e) => ({ prompt: p, engine: e })));
const batches = [];
for (let i = 0; i < jobs.length; i += 10) batches.push(jobs.slice(i, i + 10));
// 5 credits an answer; the AI Overview is a Google search with the overview add-on (5 + 2).
const credits = jobs.reduce((s, j) => s + (j.engine === "google_ai_overview" ? 7 : 5), 0);
console.error(`${prompts.length} prompts x ${engines.length} engines: about ${credits} Firecrawl credits${engines.includes(PERPLEXITY) ? " plus Perplexity (about $0.004 an answer)" : ""}`);
if (dryRun) {
  console.error("Dry run: nothing collected.");
  console.log(JSON.stringify({ dryRun: true, prompts: prompts.length, engines, credits }));
  process.exit(0);
}

const records = [];
let failed = 0;
let perplexityUsd = 0;

if (engines.includes(PERPLEXITY)) {
  if (!ENV.PERPLEXITY_API_KEY) { console.error("PERPLEXITY_API_KEY is not set"); process.exit(2); }
  await pool(prompts, 4, async (p) => {
    let rec = { promptId: p.id, prompt: p.text, engine: PERPLEXITY, observedAt: new Date().toISOString(), ok: false, text: "", sources: [], citationPills: [], extra: {} };
    for (let attempt = 0; attempt < 3 && !rec.ok; attempt++) {
      const res = await fetch("https://api.perplexity.ai/v1/agent", {
        method: "POST",
        headers: { Authorization: `Bearer ${ENV.PERPLEXITY_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ effort: "low", input: p.text }),
      });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j?.output) {
        rec.error = j?.error ?? res.status;
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        continue;
      }
      const results = j.output.filter((o) => o.type === "search_results").flatMap((o) => o.results ?? []);
      const text = j.output.filter((o) => o.type === "message").flatMap((o) => o.content ?? []).map((c) => c.text ?? "").join("");
      const byId = new Map(results.map((r) => [r.id, r]));
      const pills = [...text.matchAll(/\[web:(\d+)\]/g)]
        .map((m, n) => ({ citationPillId: n, ...(byId.get(Number(m[1])) ? { url: byId.get(Number(m[1])).url, label: byId.get(Number(m[1])).title, position: Number(m[1]) } : {}) }))
        .filter((c) => c.url);
      // Sources = the results the answer actually cites (the search returns many it does not use).
      const citedIds = new Set(pills.map((c) => c.position));
      rec = {
        ...rec,
        ok: !!text,
        text,
        sources: results.filter((r) => citedIds.has(r.id)).map((r) => ({ position: r.id, url: r.url, label: r.title, description: (r.snippet ?? "").slice(0, 300), date: r.date })),
        citationPills: pills,
        extra: { model: j.model, searchedResults: results.length },
        error: undefined,
      };
      perplexityUsd += j.usage?.cost?.total_cost ?? 0;
    }
    if (!rec.ok) failed++;
    records.push(rec);
  });
}

await pool(batches, 3, async (batch, bi) => {
  const results = await cloro(batch.map((j) => ENGINES[j.engine](j.prompt.text)));
  results.forEach((r, k) => {
    const j = batch[k];
    const res = r?.data?.result ?? null;
    // The AI Overview sits inside a Google results page; keep the page too (organic results).
    const answer = j.engine === "google_ai_overview" ? res?.aioverview ?? null : res;
    if (!r?.data?.success && !answer) failed++;
    records.push({
      promptId: j.prompt.id,
      prompt: j.prompt.text,
      engine: j.engine,
      observedAt: new Date().toISOString(),
      ok: !!answer?.text,
      text: answer?.text ?? "",
      sources: (answer?.sources ?? []).map(({ redirectLink, ...s }) => s),
      citationPills: (answer?.citationPills ?? []).map(({ redirectLink, ...c }) => c),
      // Everything else the engine returned (brand entities, shopping cards, organic results...).
      extra: Object.fromEntries(Object.entries(res ?? {}).filter(([k]) => !["text", "sources", "citationPills", "html", "markdown", "aioverview"].includes(k))),
      error: answer?.text ? undefined : r?.error ?? r?.data?.error ?? "no answer",
    });
  });
  process.stderr.write(`batch ${bi + 1}/${batches.length}\n`);
});

const day = new Date().toISOString().slice(0, 10);
const out = join(ENGINE, "sites", site, "aeo-runs", day);
mkdirSync(out, { recursive: true });
// A rerun (for example --engines copilot after a provider outage) merges into the day's run:
// a new answer replaces a failed or older one for the same prompt and engine.
const file = join(out, "answers.jsonl.gz");
if (existsSync(file)) {
  const merged = new Map(gunzipSync(readFileSync(file)).toString("utf8").trim().split("\n").map((l) => JSON.parse(l)).map((r) => [`${r.promptId}|${r.engine}`, r]));
  for (const r of records) if (r.ok || !merged.get(`${r.promptId}|${r.engine}`)?.ok) merged.set(`${r.promptId}|${r.engine}`, r);
  records.splice(0, records.length, ...merged.values());
}
writeFileSync(file, gzipSync(records.map((r) => JSON.stringify(r)).join("\n") + "\n"));
const meta = {
  site,
  collectedAt: new Date().toISOString(),
  prompts: prompts.length,
  engines,
  answers: records.length,
  withText: records.filter((r) => r.ok).length,
  byEngine: records.reduce((m, r) => ((m[r.engine] = (m[r.engine] ?? 0) + (r.ok ? 1 : 0)), m), {}),
  sourcesSaved: records.reduce((n, r) => n + r.sources.length, 0),
  failed,
  firecrawlCredits: firecrawlCredits.used,
  perplexityUsd: Math.round(perplexityUsd * 1000) / 1000,
};
writeFileSync(join(out, "run.json"), JSON.stringify(meta, null, 2) + "\n");
console.log(JSON.stringify({ out: file, answers: records.length, ...meta }, null, 2));
