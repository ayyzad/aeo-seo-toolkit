// Replay an old analysis through the ontology's AEO rules alone (no writer, no ledger), to see
// what the rules decide from the same answers after a rule change.
//
//   npx tsx tools/aeo-proof/ontology-replay.mjs --run <analysis dir> --site example-site --out <dir>

import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { arg } from "./lib.mjs";
import { buildSeed } from "./seed.mjs";
import { loadCanonical } from "../../ontology/canonical";
import { synthesizeAeoDecisions } from "../../decisions/rules/aeo";

const site = arg("site", "example-site");
const run = arg("run");
const out = arg("out");
mkdirSync(out, { recursive: true });
const seed = await buildSeed(run, site);
const C = loadCanonical(site);
const own = C.brands.find((b) => b.role === "own")?.name ?? site;
const decisions = synthesizeAeoDecisions(seed, C, own).sort((a, b) => b.score - a.score);
const actions = decisions.map((d, i) => ({ rank: i + 1, kind: d.kind, tactic: d.tactic, title: d.title, target: d.target, why: d.reasons[0] ?? "", details: [d.action, ...d.reasons.slice(1)], impact: d.score >= 0.7 ? "high" : d.score >= 0.45 ? "medium" : "low", score: d.score }));
writeFileSync(join(out, "actions.json"), JSON.stringify(actions, null, 2) + "\n");
writeFileSync(join(out, "ontology-seed.json"), JSON.stringify(seed, null, 2) + "\n");
copyFileSync(join(run, "truth-corpus.md"), join(out, "truth-corpus.md"));
const byKind = actions.reduce((m, a) => ((m[a.kind] = (m[a.kind] ?? 0) + 1), m), {});
console.log(JSON.stringify({ decisions: actions.length, byKind, misconceptions: seed.misconceptions.map((m) => `${m.id}:${m.answers}`) }, null, 2));
