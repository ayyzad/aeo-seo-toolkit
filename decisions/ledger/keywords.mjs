#!/usr/bin/env node
// Keyword fit: place every search a rival ranks for (and we do not) into one of our intent groups,
// or mark it off-topic, so a keyword gap is scored by fit and not by search volume alone.
//
// Run with tsx (it imports the ontology's TypeScript):
//   npx tsx decisions/ledger/keywords.mjs --site example-site [--env <path to .env>] [--all | --recheck]
//   --recheck after adding an intent group: re-sends "about us, no group" and unsure entries.
//
// Reads  sites/<site>/keyword-intel-snapshots/latest.json and ontology/maps/{intents,facts,brands}.json
// Writes sites/<site>/ontology/maps/keywords.json: one entry per keyword (inflections share one),
//        { key, keyword, intent: <intent id> | null, reason, at }. Review it like the other maps;
//        a wrong placement is fixed by hand and is never overwritten (only new keywords are sent,
//        unless --all).
// Cost: one Haiku call per 40 new keywords.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENGINE, arg, flag } from "../../tools/aeo-proof/lib.mjs";
import { placeKeywords, usage } from "../../tools/aeo-proof/classify.mjs";
import { keywordDedupeKey, loadCanonical } from "../../ontology/canonical";
import { mapsDir } from "../../ontology/maps";
import { filterCategoryKeywords, isCategoryRelevantKeyword, loadKeywordFilter } from "../../shared/keyword-intel/filter";
import { classifyQueryIntent } from "../../shared/keyword-intel/intent";
import { siteIntentBrands } from "../../shared/keyword-intel/site-brands";

const site = arg("site");
if (!site) throw new Error("--site is required");
const snapFile = join(ENGINE, "sites", site, "keyword-intel-snapshots", "latest.json");
if (!existsSync(snapFile)) {
  console.log(JSON.stringify({ site, note: "no keyword-intel snapshot: nothing to classify" }));
  process.exit(0);
}
const C = loadCanonical(site);
const out = join(mapsDir(site), "keywords.json");
const existing = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")).keywords : [];
const known = new Map(existing.map((k) => [k.key, k]));

// The same keywords the keyword-gap rule considers: category-relevant, a rival in the top 30,
// 50+ searches a month, not branded or a rival's navigational search.
const snap = JSON.parse(readFileSync(snapFile, "utf8"));
const filter = loadKeywordFilter(site);
const brands = siteIntentBrands(site);
const candidates = new Map();
for (const domain of snap.domains ?? []) {
  if (domain.role === "own") continue;
  const relevant = (domain.relevantKeywords?.length ? domain.relevantKeywords : filterCategoryKeywords(domain.keywords || [], { limit: 40, filter })).filter(
    (k) => k.keyword && isCategoryRelevantKeyword(k.keyword, filter),
  );
  for (const k of relevant) {
    if ((k.searchVolume ?? 0) < 50 || (k.rankGroup ?? 99) > 30) continue;
    const { intent, unwinnable } = classifyQueryIntent(k.keyword, brands);
    if (unwinnable || intent === "branded") continue;
    const key = keywordDedupeKey(k.keyword);
    if (!candidates.has(key) || candidates.get(key).searchVolume < k.searchVolume) candidates.set(key, { key, keyword: k.keyword, searchVolume: k.searchVolume });
  }
}
// --recheck: send again what may now have a better answer (after an intent group was added): every
// "about us, no group" entry (even a checked one: the options changed) and every unsure one.
const recheck = (e) => flag("recheck") && e && (e.fit === "ours-no-group" || e.needsReview);
const todo = [...candidates.values()].filter((k) => recheck(known.get(k.key)) || (!known.get(k.key)?.checkedBy && (flag("all") || !known.has(k.key))));

// The classifier places each keyword (tools/aeo-proof/classify.mjs). A hand-checked entry (checkedBy) is never re-sent.
const answers = await placeKeywords(todo.map((k) => k.keyword), C, site);
const placed = [];
const failed = [];
for (const [i, k] of todo.entries()) {
  const a = answers[i];
  if (!a.fit) {
    failed.push(k.keyword);
    continue;
  }
  placed.push({ key: k.key, keyword: k.keyword, searchVolume: k.searchVolume, fit: a.fit, intent: a.intent, p: a.p, ...(a.needsReview ? { needsReview: true } : {}), reason: "classifier", at: new Date().toISOString().slice(0, 10) });
}
for (const p of placed) known.set(p.key, p);
// Hand-checked answers (labels.json from a review) win: --labels <file> with { keywordIntent: { "<keyword>": ["<answer>", …] } }.
if (arg("labels")) {
  const labels = JSON.parse(readFileSync(arg("labels"), "utf8")).keywordIntent ?? {};
  for (const e of known.values()) {
    const ok = labels[e.keyword];
    if (!ok) continue;
    const current = e.fit === "group" ? e.intent : e.fit === "ours-no-group" ? "about_us_no_group" : "off_topic";
    const pick = ok.includes(current) ? current : ok[0];
    Object.assign(e, { fit: pick === "off_topic" ? "off-topic" : pick === "about_us_no_group" ? "ours-no-group" : "group", intent: ["off_topic", "about_us_no_group"].includes(pick) ? null : pick, checkedBy: arg("checked-by", "hand review") });
    delete e.needsReview;
  }
}
const all = [...known.values()].sort((a, b) => a.key.localeCompare(b.key));
writeFileSync(out, JSON.stringify({ version: 2, about: "Search keywords placed in intent groups (decisions/ledger/keywords.mjs). fit: group | ours-no-group | off-topic. needsReview: the model was not sure. Edit by hand and set checkedBy; reruns keep checked entries.", keywords: all }, null, 2) + "\n");

// What a person should look at: searches about us with no intent group (candidate new groups), and unsure placements.
const label = (e) => (e.fit === "group" ? e.intent : e.fit);
const ours = all.filter((e) => e.fit === "ours-no-group").sort((a, b) => (b.searchVolume ?? 0) - (a.searchVolume ?? 0));
const unsure = all.filter((e) => e.needsReview).sort((a, b) => (b.searchVolume ?? 0) - (a.searchVolume ?? 0));
writeFileSync(
  join(mapsDir(site), "keywords-review.md"),
  [
    `# Keywords to review (${new Date().toISOString().slice(0, 10)})`,
    ``,
    `## About us, but no intent group yet (${ours.length})`,
    ``,
    `These are dropped from keyword gaps until a group in intents.json covers them.`,
    ``,
    ...ours.map((e) => `- ${e.keyword} (${e.searchVolume ?? "?"}/mo)`),
    ``,
    `## Placed, but the model was not sure (${unsure.length})`,
    ``,
    `| Keyword | Monthly searches | Placed as | Probability |`,
    `|---|---|---|---|`,
    ...unsure.map((e) => `| ${e.keyword} | ${e.searchVolume ?? "?"} | ${label(e)} | ${e.p} |`),
  ].join("\n") + "\n",
);
const byFit = all.reduce((m, e) => ((m[label(e)] = (m[label(e)] ?? 0) + 1), m), {});
console.log(JSON.stringify({ site, candidates: candidates.size, sent: todo.length, placed: placed.length, unclassified: failed, oursNoGroup: ours.length, needsReview: unsure.length, byFit, classifier: usage.claude }, null, 2));
