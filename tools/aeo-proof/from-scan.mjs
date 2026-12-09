#!/usr/bin/env node
// Turn an `aeo-monitor` scan into the answers file the analysis reads.
//   npx tsx tools/aeo-proof/from-scan.mjs --site <id> [--scan <aeo-scans file>] [--out <answers.jsonl.gz>]
// Default scan: the newest full scan in sites/<id>/aeo-scans/. Default out: sites/<id>/aeo-runs/<scan date>/answers.jsonl.gz.
// One line per prompt per engine: { promptId, prompt, engine, observedAt, ok, text, sources: [{url}], citationPills: [] }.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { ENGINE, arg } from "./lib.mjs";

const ENGINES = [["chatgpt", "chatgpt"], ["gemini", "gemini"], ["claude", "claude"], ["aiOverview", "google_ai_overview"]];

export function scanToAnswers(scan) {
  const rows = [];
  for (const r of scan.results ?? []) {
    for (const [key, engine] of ENGINES) {
      const p = r[key];
      if (!p || !p.responseText) continue;
      rows.push({
        promptId: r.promptId,
        prompt: r.question,
        engine,
        observedAt: scan.scannedAt,
        ok: true,
        text: p.responseText,
        sources: (p.sourcesCited ?? []).map((url) => ({ url })),
        citationPills: [],
      });
    }
  }
  return rows;
}

export function newestFullScan(siteDir) {
  const dir = join(siteDir, "aeo-scans");
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => f.endsWith("-full.json")).sort();
  return files.length ? join(dir, files.at(-1)) : null;
}

if (process.argv[1]?.endsWith("from-scan.mjs")) {
  const site = arg("site");
  if (!site) { console.error("usage: from-scan.mjs --site <id> [--scan <file>] [--out <file>]"); process.exit(2); }
  const siteDir = join(ENGINE, "sites", site);
  const scanFile = arg("scan") ?? newestFullScan(siteDir);
  if (!scanFile) { console.error(`No full scan in ${join(siteDir, "aeo-scans")}. Run: npm run aeo-monitor -- --site ${site}`); process.exit(1); }
  const scan = JSON.parse(readFileSync(scanFile, "utf8"));
  const rows = scanToAnswers(scan);
  if (!rows.length) { console.error("The scan has no answer text to analyse."); process.exit(1); }
  const out = arg("out") ?? join(siteDir, "aeo-runs", String(scan.scannedAt).slice(0, 10), "answers.jsonl.gz");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, gzipSync(rows.map((r) => JSON.stringify(r)).join("\n") + "\n"));
  console.log(JSON.stringify({ scan: scanFile, answers: rows.length, prompts: new Set(rows.map((r) => r.promptId)).size, out }));
}
