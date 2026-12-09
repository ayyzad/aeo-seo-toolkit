#!/usr/bin/env node
// The brand index. Every brand an AEO run meets is decided once and remembered, so later runs look
// it up instead of asking again, and a competitor's own site is never taken for a list to pitch.
//
//   In the registry (ontology/maps/brands.json)   resolves as before.
//   Already decided (ontology/maps/brands-seen.json)   not asked again: retailers, payment methods,
//       publishers, tools in another market, generic words, and names no reader was sure of
//       (listed in brands-review.md for a person to settle).
//   New, named in 3+ answers   one fast-model read (batched) decides competitor | other | not a
//       brand; below 0.8 confidence it is left unsure. A sure competitor is added to brands.json
//       with the cited sites that carry its name; everything else goes to brands-seen.json.
//   A product line of a registered brand ("Steamwell Pro 2")   becomes that brand's alias, no call.
//   A cited site carrying a registered brand's name (steamwell.example for Steamwell), cited in an
//       answer that names the brand   is added to that brand's domains, no call.
//
// analyze.mjs runs it after reading the answers. To index an earlier analysis:
//   npx tsx tools/aeo-proof/brand-index.mjs --site example-site --run <analysis dir> --answers <answers.jsonl.gz> [--dry-run]

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { ENGINE, arg, flag, hostOf, normUrl } from "./lib.mjs";
import { TASKS, classifyAll } from "./classify.mjs";
import { canonBrand, loadCanonical, normText } from "../../ontology/canonical";
import { formatRegistry, hostCarries, regDomain, token } from "./brand-names.mjs";

export { formatRegistry, hostCarries, hostName, regDomain } from "./brand-names.mjs";

export const MIN_ANSWERS = 3;
export const SURE_BRAND = 0.8;

const mapsDir = (site) => join(ENGINE, "sites", site, "ontology", "maps");

export function loadSeen(site) {
  const f = join(mapsDir(site), "brands-seen.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : { version: 1, site, names: {} };
}

/**
 * answers: [{ text, cited: [url], names: [brand names the reader found] }].
 * Returns what changed; writes brands.json, brands-seen.json and brands-review.md unless dryRun.
 */
export async function indexBrands({ site, answers, minAnswers = MIN_ANSWERS, dryRun = false }) {
  const C = loadCanonical(site);
  const registryPath = join(mapsDir(site), "brands.json");
  const registry = JSON.parse(readFileSync(registryPath, "utf8"));
  const seen = loadSeen(site);
  const own = registry.brands.find((b) => b.role === "own");
  const confusions = (own?.notConfusedWith ?? []).flatMap((x) => [x.name, ...(x.terms ?? [])]).map(token).filter((t) => t.length >= 4);
  const registered = new Set(registry.brands.flatMap((b) => b.domains ?? []).filter((d) => !d.includes("/")).map((d) => d.replace(/^www\./, "")));
  for (const x of own?.notConfusedWith ?? []) for (const d of x.domains ?? []) if (!d.includes("/")) registered.add(d.replace(/^www\./, ""));
  const takenHosts = { has: (h) => [...registered].some((d) => h === d || h.endsWith(`.${d}`)), add: (h) => registered.add(h) };
  const nameRe = (n) => new RegExp(`(^|[^a-z0-9])${n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`);
  const textOf = answers.map((a) => (a.text ?? "").toLowerCase());
  const hostsOf = answers.map((a) => [...new Set((a.cited ?? []).map((u) => hostOf(normUrl(u))).filter(Boolean))]);
  /** Hosts cited in answers whose text names one of these names. */
  const hostsNear = (names) => {
    const res = names.filter((n) => n.length >= 3).map(nameRe);
    const out = new Map();
    textOf.forEach((t, i) => {
      if (res.some((r) => r.test(t))) for (const h of hostsOf[i]) out.set(h, (out.get(h) ?? 0) + 1);
    });
    return out;
  };
  const change = { domainsAdded: [], aliasesAdded: [], competitorsAdded: [], decided: {}, unsure: [], asked: 0 };

  // ---- 1. Registered brands: cited sites carrying their name -------------------------------------
  for (const b of registry.brands) {
    if (b.role === "own") continue;
    const names = [b.name, ...(b.aliases ?? [])];
    for (const [host] of hostsNear(names)) {
      const h = regDomain(host);
      if (takenHosts.has(h) || !names.some((n) => hostCarries(h, n))) continue;
      (b.domains ??= []).push(h);
      takenHosts.add(h);
      change.domainsAdded.push(`${b.name}: ${h}`);
    }
  }

  // ---- 2. Names the registry lacks -------------------------------------------------------------
  const counts = new Map();
  answers.forEach((a) => {
    for (const n of new Set((a.names ?? []).map((x) => x.trim()).filter(Boolean))) {
      if (canonBrand(C, n)) continue;
      const k = normText(n);
      if (!k || seen.names[k] || confusions.includes(token(n))) continue;
      const c = counts.get(k) ?? { name: n, answers: 0 };
      c.answers++;
      counts.set(k, c);
    }
  });
  const candidates = [...counts.entries()].filter(([, c]) => c.answers >= minAnswers);

  // A product line of a registered brand: "Steamwell Pro 2" → Steamwell.
  const lines = [];
  for (const [k, c] of candidates) {
    const parent = registry.brands.find((b) => b.role !== "own" && [b.name, ...(b.aliases ?? [])].some((n) => normText(n).length >= 4 && k.startsWith(normText(n) + " ")));
    if (!parent) continue;
    parent.aliases = [...new Set([...(parent.aliases ?? []), k])];
    change.aliasesAdded.push(`${parent.name}: ${c.name}`);
    lines.push(k);
  }

  const toAsk = candidates.filter(([k]) => !lines.includes(k)).map(([k, c]) => {
    // Two quotes from different answers, so a name used two ways ("Cuppa", a tea brand and a
    // coffee brand) is not read from one of them alone.
    const quotes = textOf.flatMap((t, i) => (nameRe(c.name).test(t) ? [answers[i].text] : [])).slice(0, 2).map((t) => {
      const at = Math.max(0, t.toLowerCase().indexOf(c.name.toLowerCase()) - 120);
      return t.slice(at, at + 260).replace(/\s+/g, " ");
    });
    return { key: k, name: c.name, answers: c.answers, context: quotes.join(" … ") };
  });
  const today = new Date().toISOString().slice(0, 10);
  if (toAsk.length) {
    const task = TASKS.brandKind(C, site);
    const verdicts = await classifyAll(task, toAsk, { batch: 25 });
    change.asked = toAsk.length;
    toAsk.forEach((it, i) => {
      const v = verdicts[i] ?? {};
      const sure = !!v.choice && v.confidence >= SURE_BRAND;
      if (sure && v.choice === "competitor") {
        const slug = it.key.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        if (registry.brands.some((b) => b.slug === slug)) return;
        const domains = [...new Set([...hostsNear([it.name]).keys()].map(regDomain))].filter((h) => !takenHosts.has(h) && hostCarries(h, it.name));
        domains.forEach((h) => takenHosts.add(h));
        registry.brands.push({ slug, name: it.name, role: "competitor", aliases: [it.key], domains });
        change.competitorsAdded.push(`${it.name}${domains.length ? ` (${domains.join(", ")})` : ""}`);
        return;
      }
      const kind = sure ? v.choice : "unsure";
      seen.names[it.key] = { name: it.name, kind, ...(sure ? {} : { lean: v.choice ?? null }), confidence: Math.round((v.confidence ?? 0) * 100) / 100, answers: it.answers, context: it.context.slice(0, 240), decidedAt: today, by: "claude" };
      change.decided[kind] = (change.decided[kind] ?? 0) + 1;
      if (!sure) change.unsure.push(`${it.name} (${v.choice ?? "none"} ${Math.round((v.confidence ?? 0) * 100) / 100})`);
    });
  }

  if (!dryRun) {
    writeFileSync(registryPath, formatRegistry(registry));
    loadCanonical(site); // throws if the registry no longer loads
    writeFileSync(join(mapsDir(site), "brands-seen.json"), JSON.stringify(seen, null, 1) + "\n");
    writeReview(site, seen);
  }
  return change;
}

/** The names no reader was sure of, for a person to settle. */
function writeReview(site, seen) {
  const rows = Object.entries(seen.names).filter(([, v]) => v.kind === "unsure").sort((a, b) => b[1].answers - a[1].answers);
  const md = [
    `# Brands to settle (${site})`,
    "",
    "Names the AI answers use that the brand index could not place with confidence. Each is asked about once and then left here.",
    "- **A competitor:** add it to `brands.json` (role `competitor`, its domain) and delete its entry in `brands-seen.json`.",
    "- **Not a competitor:** set its `kind` in `brands-seen.json` to `other` or `not_a_brand`.",
    "",
    "| Name | Answers | Reader's lean | Seen in |",
    "|---|---|---|---|",
    ...rows.map(([, v]) => `| ${v.name} | ${v.answers ?? "?"} | ${v.lean ?? "none"} (${v.confidence ?? "by hand"}) | ${(v.note ?? v.context ?? "").replace(/\|/g, "/").slice(0, 140)} |`),
    "",
  ].join("\n");
  writeFileSync(join(mapsDir(site), "brands-review.md"), md);
}

// ---- CLI: index an earlier analysis ----------------------------------------------------------
if (process.argv[1]?.endsWith("brand-index.mjs")) {
  const site = arg("site", "example-site");
  const raw = gunzipSync(readFileSync(arg("answers"))).toString("utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((a) => a.ok);
  // answers-read.json keeps the slugs of brands an answer recommends or picks first; unregistered
  // ones are "unknown:<name>". Its ids are c<i> over the same ok answers analyze.mjs read.
  const read = JSON.parse(readFileSync(join(arg("run"), "answers-read.json"), "utf8"));
  const byId = new Map(read.map((r) => [r.id, r]));
  const answers = raw.map((a, i) => {
    const r = byId.get(`c${i}`) ?? {};
    const names = [...(r.recommended ?? []), r.topPick].filter((s) => typeof s === "string" && s.startsWith("unknown:")).map((s) => s.slice(8));
    return { text: a.text, cited: [...a.sources, ...a.citationPills].map((s) => s.url).filter(Boolean), names };
  });
  const change = await indexBrands({ site, answers, dryRun: flag("dry-run") });
  console.log(JSON.stringify({ site, answers: answers.length, ...change }, null, 2));
}
