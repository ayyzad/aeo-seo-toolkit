#!/usr/bin/env node
// Answers -> analysis -> ontology seed, in one command.
//   npm run aeo-analyze -- --site <id> [--source firecrawl|monitor] [--scan <aeo-scans file>] [--no-brand-index] [--limit n] [--dry-run]
// --limit n: a starter scan of n questions from the panel (a mix of branded, competitor and unbranded), for a first
// look at a fraction of the credits. Leave it off for the whole panel.
// --dry-run prints what collecting the answers would cost and stops (the analysis that follows adds Claude calls and
// about one Firecrawl scrape per cited page, which depend on the answers).
// 1. Get the answers into sites/<id>/aeo-runs/<date>/answers.jsonl.gz, one of two ways:
//    firecrawl (default when FIRECRAWL_API_KEY is set): collect.mjs asks the consumer apps (ChatGPT, Gemini,
//      Google AI Mode, Copilot, AI Overviews, plus Perplexity if keyed) through Firecrawl, 5 credits an answer.
//    monitor (default without a Firecrawl key, or with --scan): from-scan.mjs converts the newest full
//      `aeo-monitor` scan, which calls the OpenAI, Gemini and Claude developer APIs directly.
// 2. analyze: read every answer, check claims against your facts and live pages, write actions
//    (this step calls Claude and Firecrawl and costs money; it prints what it used)
// 3. the analysis also writes sites/<id>/aeo-runs/latest.json, the seed `npm run intelligence` reads.

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { ENGINE, ENV, arg, flag } from "./lib.mjs";

const site = arg("site");
if (!site || !/^[a-z0-9][a-z0-9-]*$/.test(site)) { console.error("usage: run.mjs --site <id> [--source firecrawl|monitor] [--scan <file>] [--no-brand-index]"); process.exit(2); }

const limit = arg("limit") ? ["--limit", arg("limit")] : [];
const tsx = (args) => spawnSync("npx", ["tsx", ...args], { stdio: ["inherit", "pipe", "inherit"], encoding: "utf8", cwd: ENGINE });

const source = arg("source", ENV.FIRECRAWL_API_KEY && !arg("scan") ? "firecrawl" : "monitor");
if (!["firecrawl", "monitor"].includes(source)) { console.error("--source must be firecrawl or monitor"); process.exit(2); }
if (flag("dry-run")) {
  if (source !== "firecrawl") { console.log("Dry run: answers would come from the newest aeo-monitor scan (no Firecrawl collection)."); process.exit(0); }
  const d = tsx(["tools/aeo-proof/collect.mjs", "--site", site, ...limit, "--dry-run"]);
  if (d.status !== 0) process.exit(d.status ?? 1);
  const { credits, prompts, engines } = JSON.parse(d.stdout.trim().split("\n").at(-1));
  console.log(`Dry run: collecting ${prompts} questions from ${engines.length} engines would cost about ${credits} Firecrawl credits, plus the analysis (Claude, and a scrape per cited page).`);
  process.exit(0);
}
const conv = source === "firecrawl"
  ? tsx(["tools/aeo-proof/collect.mjs", "--site", site, ...limit])
  : tsx([join("tools/aeo-proof/from-scan.mjs"), "--site", site, ...(arg("scan") ? ["--scan", arg("scan")] : [])]);
if (conv.status !== 0) process.exit(conv.status ?? 1);
const { out: answers, answers: n } = source === "firecrawl" ? JSON.parse(conv.stdout) : JSON.parse(conv.stdout.trim().split("\n").at(-1));
console.log(`${n} answers -> ${answers}`);

const runDir = join(answers, "..", "analysis");
const args = ["tools/aeo-proof/analyze.mjs", "--site", site, "--answers", answers, "--out", runDir, ...(flag("no-brand-index") ? ["--no-brand-index"] : [])];
const r = spawnSync("npx", ["tsx", ...args], { stdio: "inherit", cwd: ENGINE });
if (r.status === 0) console.log(`\nDone. Actions: ${join(runDir, "actions.md")}\nNext: npm run intelligence -- --site ${site}`);
process.exit(r.status ?? 1);
