#!/usr/bin/env node
// Score prioritize's prompt variants against the labelled set (priority-eval.json). Every variant
// judges every open action from scratch (as `prioritize --all` would); nothing is written to the
// ledger. Results go to <repo>/.context/priority-eval/<site>-<time>.json.
//
//   npx tsx decisions/ledger/priority-eval.mjs --site example-site [--variants v0-baseline,v2-rules] [--runs 2]
//
// Reports per variant: labelled accuracy, the misses, quadrant counts, the share put in
// urgent-important, and (with --runs 2+) how often two runs agree on the same action.
// Cost: one Sonnet call per variant per run per 60 open actions.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENGINE, MODELS, arg, askJson, usage } from "../../tools/aeo-proof/lib.mjs";
import { PRIORITIES, VARIANTS, judge } from "./priority.mjs";
import { loadLearnings, loadLedger } from "./store.mjs";

const site = arg("site");
if (!site) throw new Error("--site is required");
const siteDir = join(ENGINE, "sites", site);
const variants = arg("variants", VARIANTS.join(",")).split(",");
const runs = Number(arg("runs", "1"));
const OPEN = ["suggested", "in_progress", "sent"];
const today = new Date().toISOString().slice(0, 10);

const ledger = await loadLedger(site);
const learnings = await loadLearnings(site);
const open = ledger.actions.filter((a) => OPEN.includes(a.status));
const labels = JSON.parse(readFileSync(join(ENGINE, "decisions/ledger/priority-eval.json"), "utf8")).labels[site] ?? [];
const byId = new Map(open.map((a) => [a.id, a]));
const missing = labels.filter((l) => !byId.has(l.id)).map((l) => l.id);
if (missing.length) console.log(`labelled but not open (skipped): ${missing.join(", ")}`);
const scored = labels.filter((l) => byId.has(l.id));

const jobs = variants.flatMap((v) => Array.from({ length: runs }, (_, run) => ({ v, run })));
const results = await Promise.all(
  jobs.map(async ({ v, run }) => {
    const out = await judge({ askJson, model: MODELS.judge, site, siteDir, learnings, today, todo: open, open: [], variant: v });
    return { variant: v, run, out: new Map(out.map((x) => [x.id, x])) };
  }),
);

const report = { site, at: new Date().toISOString(), open: open.length, labelled: scored.length, variants: {} };
for (const v of variants) {
  const rs = results.filter((r) => r.variant === v);
  const per = rs.map((r) => {
    const misses = scored.filter((l) => r.out.get(l.id)?.priority !== l.expect).map((l) => ({ id: l.id, expect: l.expect, got: r.out.get(l.id)?.priority ?? "(none)", title: byId.get(l.id).title.slice(0, 70), reason: r.out.get(l.id)?.reason }));
    const counts = Object.fromEntries(Object.keys(PRIORITIES).map((k) => [k, [...r.out.values()].filter((x) => x.priority === k).length]));
    return { run: r.run, correct: scored.length - misses.length, returned: r.out.size, counts, misses };
  });
  const agree = rs.length > 1 ? open.filter((a) => rs.every((r) => r.out.get(a.id)?.priority === rs[0].out.get(a.id)?.priority)).length : null;
  report.variants[v] = { runs: per, agreementAcrossRuns: agree == null ? null : `${agree}/${open.length}` };
}

const dir = join(ENGINE, "../../.context/priority-eval");
if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
const file = join(dir, `${site}-${report.at.replace(/[:.]/g, "-")}.json`);
writeFileSync(file, JSON.stringify({ ...report, detail: results.map((r) => ({ variant: r.variant, run: r.run, out: [...r.out.values()] })) }, null, 2));

for (const [v, r] of Object.entries(report.variants)) {
  console.log(`\n${v}: ${r.runs.map((x) => `${x.correct}/${scored.length}`).join(", ")} correct${r.agreementAcrossRuns ? `; runs agree on ${r.agreementAcrossRuns}` : ""}`);
  for (const x of r.runs) {
    console.log(`  run ${x.run}: ${Object.entries(x.counts).map(([k, n]) => `${k} ${n}`).join(", ")} (returned ${x.returned}/${open.length})`);
    for (const m of x.misses) console.log(`    ✗ ${m.id} expected ${m.expect}, got ${m.got}: ${m.title}`);
  }
}
console.log(`\ntokens in ${usage.input}, out ${usage.output}; results: ${file}`);
