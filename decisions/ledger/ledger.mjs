#!/usr/bin/env node
// The action ledger: every actionable item from AEO, SEO and our own changes, what we
// actually did, a baseline, scheduled result checks, and the outcome, so we learn which tactics
// work and stop repeating the ones that do not.
//
// Run with tsx (it imports the ontology's TypeScript): npx tsx decisions/ledger/ledger.mjs <command> …
//   node decisions/ledger/ledger.mjs import  --site example-site     # experiments + optimization logs
//   node decisions/ledger/ledger.mjs list    --site example-site [--status open|done|…] [--due] [--execution code] [--priority urgent-important]
//   node decisions/ledger/ledger.mjs mark    --site example-site --id a-1234 --status done --what "Rewrote the FAQ warranty line" [--date 2026-12-08]
//   node decisions/ledger/ledger.mjs log     --site example-site --tactic list-row-pitch --target <list url> --title "Pitch X" --status sent --what "Emailed …" [--why "…"] [--date 2026-12-09]   # work we did by hand (source: manual)
//   node decisions/ledger/ledger.mjs check   --site example-site --run <aeo-proof analysis dir>   # score due AEO checks
//   node decisions/ledger/ledger.mjs learn   --site example-site     # tactic track record (database) + learnings.md (local copy)
//   node decisions/ledger/ledger.mjs sync-ontology --site example-site [--run <aeo-proof analysis dir>] [--dry-run]   # the ontology's decisions → suggestions (--run rebuilds them from that run first)
//   node decisions/ledger/ledger.mjs tag     --site example-site [--dry-run]         # accuracy actions → their misconception
//   node decisions/ledger/ledger.mjs migrate --site example-site [--dry-run]         # relabel, re-key, merge duplicates
//   node decisions/ledger/ledger.mjs validate --site example-site
//   node decisions/ledger/ledger.mjs classify   --site example-site [--dry-run]       # execution category on every action (rule, free)
//   node decisions/ledger/ledger.mjs prioritize --site example-site [--all] [--dry-run] [--variant v2-rules]   # urgent/important quadrant on open actions (agent; priority.mjs)
//   node decisions/ledger/priority-eval.mjs --site example-site [--variants v0-baseline,v2-rules] [--runs 2]  # score prompt variants against priority-eval.json
//   node decisions/ledger/ledger.mjs set --site example-site --id a-1234 [--execution code] [--priority urgent-important] [--note "…"]
//   node decisions/ledger/ledger.mjs history --site example-site --id a-1234      # every change to one action: when, who, which fields
//   node decisions/ledger/ledger.mjs export  --site example-site [--out <file>]  # the whole ledger as JSON (the old actions.json shape)
//   node decisions/ledger/ledger.mjs db-init                                       # apply schema.sql (idempotent)
//   node decisions/ledger/ledger.mjs db-import --site example-site                # one time: actions.json + learnings.json → an empty database
//   (keyword fit for the keyword-gap rule: npx tsx decisions/ledger/keywords.mjs --site example-site)
//
// The same work = the same subject (a page, a rival, an intent group, a misconception: see
// canonical.subjectOf) with the same tactic; each tactic belongs to one kind.
//
// Storage: Postgres on Neon (store.mjs, schema.sql; DATABASE_URL in .env or the environment, or --env <file>).
// The ledger and the tactic track record are rows, not files in the repo, so recording work needs no
// commit. Every change is logged with its before and after (`history`). sites/<site>/learnings.md is a
// local, git-ignored copy; events.json is a hand-edited input and stays in git.
// Status flow: suggested → in_progress → sent (outreach) → done (shipped) → verified (the change is
// live / the list now names us) → outcome on each check: worked | no_effect | worse | inconclusive.
// Side exits: dismissed (we chose not to), superseded (the evidence went away).

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getSite } from "../../shared/sites/registry";
import { ENGINE, MODELS, arg, askJson, flag, pool, scrapeMarkdown } from "../../tools/aeo-proof/lib.mjs";
import { TACTICS, canonPage, canonPrompt, currentTactic, isPageSubject, keywordDedupeKey, kindOf, loadCanonical, matchMisconceptions, normUrl, subjectOf, validateLabels } from "../../ontology/canonical";
import { loadOntologyMaps } from "../../ontology/maps";
import { planSync } from "./plan.mjs";
import { pitchBlocker, replyBlocker } from "../rules/aeo";
import { buildIntelligence } from "../../ontology/build";
import { DRIVER_LABEL } from "../../ontology/types";
import { tagMisconceptions } from "../../tools/aeo-proof/classify.mjs";
import { EXECUTIONS, applyExecution } from "./execution.mjs";
import { DEFAULT_VARIANT, PRIORITIES, VARIANTS, judge } from "./priority.mjs";
import * as store from "./store.mjs";

// ---- Vocabulary ---------------------------------------------------------------------------
// Tactics are the unit of learning: "did a direct-answer opener work on our own pages?" They are
// a closed list so outcomes add up; a new tactic is added here, not invented per action.
export { TACTICS };
const ALL_TACTICS = [...new Set(Object.values(TACTICS).flat())];
// When to check a shipped change, in days. Answer engines that search live (ChatGPT, Perplexity,
// AI Mode) move within days; Google's index and GSC numbers need weeks; a pitched list needs time
// for the editor.
export const CHECK_DAYS = { page_edit: [7, 14, 28], accuracy: [7, 14, 28], technical: [7, 14, 28], new_page: [14, 28, 56], outreach: [14, 28, 56], community: [14, 28], meta: [28, 56], content: [28, 56] };
const OPEN = ["suggested", "in_progress", "sent"];
const CLOSED = ["dismissed", "superseded"];

const site = arg("site");
const siteDir = join(ENGINE, "sites", site ?? "");
// The site's own URL and the pattern that says a page names us, from its config.
const siteCfg = site ? getSite(site) : null;
const siteUrl = siteCfg ? `https://${siteCfg.domain}` : "";
const ownNameRe = siteCfg ? new RegExp([siteCfg.displayName, siteCfg.domain].map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i") : /$^/;
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d, n) => new Date(new Date(d).getTime() + n * 86_400_000).toISOString().slice(0, 10);
// Experiments that only re-check a trend (kind "watch"): their actions change nothing.
const watchRefsCache = new Map();
const watchRefsFor = (dir = siteDir) => {
  if (!watchRefsCache.has(dir)) {
    const f = join(dir, "experiments.json");
    watchRefsCache.set(dir, existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).experiments ?? []).filter((e) => e.kind === "watch").map((e) => e.id) : []);
  }
  return watchRefsCache.get(dir);
};
export { PRIORITIES };
// Where the site's pages live, for the execution rule (execution.mjs): its own hosts, from its
// config and the own brand's domains in ontology/maps/brands.json.
const execHosts = () => {
  if (!siteCfg) return {};
  const maps = loadOntologyMaps(site);
  const own = maps.brands.find((b) => b.role === "own");
  const siteHosts = [...new Set([siteCfg.domain, ...(own?.domains ?? [])].map((d) => d.replace(/^www\./, "")).filter((d) => !d.includes("/")))];
  return { siteHosts, contentHosts: [siteCfg.domain.replace(/^www\./, "")] };
};
const execOpts = () => ({ watchRefs: watchRefsFor(), hosts: execHosts() });

// The ledger lives in Postgres (store.mjs), not in the repo: { version, site, actions } as before.
export const loadLedger = (ledgerSite = site) => store.loadLedger(ledgerSite);
export async function saveLedger(ledger) {
  const r = await store.saveLedger(ledger);
  console.error(`ledger ${ledger.site}: ${r.inserted} added, ${r.updated} changed, ${r.deleted} removed`);
  return r;
}
const slug = (s) => String(s ?? "").toLowerCase().replace(/https?:\/\//, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
/**
 * Same subject, same tactic = the same piece of work (canonical.subjectOf: a page, a rival, an
 * intent group, a misconception…; never a title with counts in it). The kind follows from the
 * tactic. attemptOf separates deliberate repeats (a second rewrite of the same page on a new date).
 */
export const actionKey = (a) => [a.kind, a.subject ?? (a.target ? `page:${normUrl(a.target)}` : `title:${slug(a.title)}`), a.tactic ?? "?", ...(a.attemptOf ? [a.attemptOf] : [])].join("|");
const idFor = (key) => `a-${createHash("sha1").update(key).digest("hex").slice(0, 8)}`;
const event = (a, ev, note, at = new Date().toISOString(), by = "engine") => (a.history ??= []).push({ at, event: ev, by, ...(note ? { note } : {}) });

/** Schedule checks from the day the change shipped. */
function schedule(a) {
  if (!a.doneAt || a.checks?.length) return;
  a.checks = (CHECK_DAYS[a.kind] ?? [14, 28]).map((d) => ({ window: `+${d}d`, due: addDays(a.doneAt, d), verdict: "pending" }));
}

/**
 * Add or update an action. A rerun that proposes the same work updates its evidence instead of
 * adding a duplicate. Proposing a tactic that already failed on the same target is refused unless
 * the action says how it differs (variationNote); a different tactic on that target is linked as a
 * new attempt.
 */
const canonCache = new Map();
const canonFor = (s) => (canonCache.has(s) ? canonCache.get(s) : canonCache.set(s, loadCanonical(s)).get(s));
/**
 * Canonical ids on an action: the page it targets, the prompts it should move, the misconception it
 * fixes, the kind its tactic belongs to, and its subject (what the work is about).
 */
export function canonicalize(ledgerSite, a) {
  const c = canonFor(ledgerSite);
  if (a.target) {
    const canon = canonPage(c, a.target);
    // Metrics follow a redirect; a tactic's success or failure belongs to the exact page it was tried on.
    if (canon !== normUrl(a.target) && !a.originalTarget) a.originalTarget = normUrl(a.target);
    a.target = canon;
  }
  const ids = [], unresolved = [];
  for (const t of a.prompts ?? []) {
    const id = canonPrompt(c, { text: t });
    id ? ids.push(id) : unresolved.push(t);
  }
  for (const s of a.promptSources ?? []) {
    const id = canonPrompt(c, { source: s });
    if (id) ids.push(id);
  }
  a.promptIds = [...new Set([...(a.promptIds ?? []).filter((x) => c.promptById.has(x)), ...ids])];
  if (unresolved.length) a.unresolvedPrompts = unresolved;
  else delete a.unresolvedPrompts;
  // One kind per tactic: a retired or misfiled pair is re-homed ("page_edit/claim-fix" is accuracy).
  const tactic = currentTactic(a.kind, a.tactic);
  if (tactic) (a.tactic = tactic), (a.kind = kindOf(tactic));
  // An accuracy action names the wrong claim in its title or its why; other work only in its title.
  if (["accuracy", "page_edit"].includes(a.kind)) {
    const m = matchMisconceptions(c, [a.title, ...(a.kind === "accuracy" ? [a.why ?? ""] : []), ...(a.claimPhrases ?? [])].join(" "));
    if (m.length) a.misconceptions = [...new Set([...(a.misconceptions ?? []), ...m])];
  }
  a.subject = subjectOf(c, a);
  return a;
}

/** The ledger action doing the same work as this input, open ones first; null when there is none. */
export function findSame(ledger, input) {
  const a = canonicalize(ledger.site ?? site, { ...input });
  const key = actionKey(a);
  const all = ledger.actions.filter((x) => x.key === key);
  return all.find((x) => !CLOSED.includes(x.status)) ?? all[0] ?? null;
}

/** The seed each ontology decision type comes from: a type is only judged when its seed was loaded for the run. */
const SEED_OF = { "aeo-gap": "aeo", "product-gap": "store", "local-gap": "local" };

/**
 * Untouched suggestions the latest decisions no longer back: the analysis stopped finding the problem (a fact
 * corrected, a page fixed, a check that was wrong). Held-back decisions still back their action. Only
 * `suggested` actions from a decision type whose seed this report loaded; anything someone acted on stays.
 */
export function staleSuggestions(ledger, report, inputOf) {
  const loaded = new Set(report.seedsLoaded ?? []);
  const backed = new Set();
  for (const d of [...(report.decisions ?? []), ...(report.suppressed ?? []).map((x) => x.decision)]) {
    const a = findSame(ledger, inputOf(d));
    if (a) backed.add(a.id);
  }
  return ledger.actions.filter((a) => {
    const type = a.source?.startsWith("ontology:") ? a.source.slice("ontology:".length) : null;
    return a.status === "suggested" && type && loaded.has(SEED_OF[type]) && !backed.has(a.id);
  });
}

export function upsert(ledger, input, { source = "aeo", runRef } = {}) {
  const a = canonicalize(ledger.site, { ...input });
  a.key = actionKey(a);
  const same = ledger.actions.filter((x) => x.key === a.key);
  const existing = same.find((x) => !CLOSED.includes(x.status)) ?? same[0];
  if (existing) {
    if (CLOSED.includes(existing.status)) return { action: existing, result: "closed" };
    existing.evidence = a.evidence ?? existing.evidence;
    existing.why = a.why ?? existing.why;
    existing.impact = a.impact ?? existing.impact;
    existing.score = a.score ?? existing.score;
    existing.driver = a.driver ?? existing.driver;
    existing.promptIds = [...new Set([...(existing.promptIds ?? []), ...(a.promptIds ?? [])])];
    // Same work on another page (a fact stated on several pages): one action, every page listed.
    if (a.target && existing.target && a.target !== existing.target) existing.alsoOn = [...new Set([...(existing.alsoOn ?? []), a.target])];
    existing.lastSeen = { at: today(), runRef };
    existing.updatedAt = today();
    if (a.brief && !existing.brief) existing.brief = a.brief;
    applyExecution(existing, execOpts());
    return { action: existing, result: "updated" };
  }
  // Earlier attempts on the same subject (any tactic of the same kind); a tactic that failed there
  // is refused unless the new attempt says how it differs. On a page, only the exact page counts.
  const sameTarget = ledger.actions.filter((x) => x.kind === a.kind && x.subject === a.subject && (!isPageSubject(a.subject) || (x.originalTarget ?? x.target) === (a.originalTarget ?? a.target)));
  const failedSame = sameTarget.find((x) => x.tactic === a.tactic && ["no_effect", "worse"].includes(x.outcome));
  if (failedSame && !a.variationNote) return { action: failedSame, result: "refused: same tactic already failed here" };
  const action = {
    id: idFor(a.key),
    key: a.key,
    source,
    sourceRef: a.sourceRef ?? null,
    kind: a.kind,
    tactic: a.tactic ?? null,
    subject: a.subject,
    // The rule's own subject and intent group, kept so the subject can be recomputed and checked.
    ...(a.subjectId && !/^(url|proposal|page|opp):/.test(a.subjectId) ? { subjectId: a.subjectId } : {}),
    ...(a.intent ? { intent: a.intent } : {}),
    ...(a.attemptOf ? { attemptOf: a.attemptOf } : {}),
    ...(a.driver ? { driver: a.driver } : {}),
    title: a.title,
    target: a.target ?? null,
    prompts: a.prompts ?? [],
    promptIds: a.promptIds ?? [],
    ...(a.unresolvedPrompts ? { unresolvedPrompts: a.unresolvedPrompts } : {}),
    ...(a.misconceptions ? { misconceptions: a.misconceptions } : {}),
    ...(a.originalTarget ? { originalTarget: a.originalTarget } : {}),
    queries: a.queries ?? [],
    why: a.why ?? null,
    evidence: a.evidence ?? [],
    ...(a.brief ? { brief: a.brief } : {}),
    impact: a.impact ?? null,
    status: a.status ?? "suggested",
    createdAt: a.createdAt ?? today(),
    updatedAt: today(),
    lastSeen: runRef ? { at: today(), runRef } : null,
    doneAt: a.doneAt ?? null,
    change: a.change ?? null,
    baseline: a.baseline ?? null,
    checks: a.checks ?? [],
    outcome: a.outcome ?? null,
    attempt: sameTarget.length + 1,
    previousAttempts: sameTarget.map((x) => x.id),
    variationNote: a.variationNote ?? null,
    history: a.history ?? [],
  };
  if (!action.history.length) event(action, "added", `from ${source}${runRef ? ` (${runRef})` : ""}`);
  applyExecution(action, execOpts());
  schedule(action);
  ledger.actions.push(action);
  return { action, result: "added" };
}

// ---- Import: SEO experiments, the optimization logs ---------------------------
async function inferTactics(items) {
  const out = [];
  for (let i = 0; i < items.length; i += 40) {
    const r = await askJson({
      model: MODELS.fast,
      system: `Classify each marketing action into one tactic from this list per kind: ${JSON.stringify(TACTICS)}. Return a JSON array [{"i":n,"kind":"…","tactic":"…"}] only. Keep the given kind unless it is clearly wrong; "accuracy" = fixing a wrong claim about the brand.`,
      user: JSON.stringify(items.slice(i, i + 40)),
      maxTokens: 3000,
    }).catch(() => []);
    out.push(...r);
  }
  return out;
}

async function importAll() {
  const ledger = await loadLedger();
  const counts = {};
  const add = (input, opts) => {
    const r = upsert(ledger, input, opts);
    counts[`${opts.source}:${r.result}`] = (counts[`${opts.source}:${r.result}`] ?? 0) + 1;
  };

  // 1. SEO experiments: measured already; their verdicts become outcomes.
  const expFile = join(siteDir, "experiments.json");
  if (existsSync(expFile)) {
    const exps = JSON.parse(readFileSync(expFile, "utf8")).experiments ?? [];
    const tactics = await inferTactics(exps.map((e, i) => ({ i, kind: /meta|ctr/.test(e.kind) ? "meta" : /aeo/.test(e.kind) ? "page_edit" : "content", title: e.id, why: e.hypothesis, change: e.change })));
    for (const [i, e] of exps.entries()) {
      const t = tactics.find((x) => x.i === i) ?? {};
      const verdictOf = (v) => (/IMPROVED|WIN|SUCCESS/i.test(v) ? "worked" : /DECLINED|WORSE|LOSS/i.test(v) ? "worse" : /NO.?(CHANGE|EFFECT)|FLAT/i.test(v) ? "no_effect" : "inconclusive");
      const checks = (e.checks ?? []).map((c) => ({ window: c.window ?? `${c.daysSincePublish ?? "?"}d`, due: c.date, at: c.date, verdict: verdictOf(c.verdict ?? ""), metrics: Object.fromEntries(Object.entries(c).filter(([k]) => !["date", "verdict", "note", "window"].includes(k))), note: c.verdict + (c.note ? ` — ${c.note}` : "") }));
      const last = checks.at(-1);
      add(
        {
          sourceRef: e.id,
          kind: t.kind ?? "content",
          tactic: t.tactic ?? null,
          title: `${e.id}: ${typeof e.change === "string" ? e.change.slice(0, 140) : (e.hypothesis ?? "").slice(0, 140)}`,
          target: e.slug ? `${siteUrl}/blog/${e.slug}` : null,
          why: e.hypothesis,
          evidence: [e.successCriteria].filter(Boolean),
          status: e.status === "superseded" ? "superseded" : "done",
          doneAt: e.publishedAt ?? null,
          change: { what: typeof e.change === "string" ? e.change : JSON.stringify(e.change ?? e.hypothesis ?? "").slice(0, 600) },
          baseline: e.baseline ? { source: "experiments.json", metrics: e.baseline } : null,
          checks: checks.length ? checks : undefined,
          outcome: e.status === "closed" && last ? last.verdict : null,
          history: [{ at: new Date().toISOString(), event: "imported", by: "engine", note: `experiments.json (${e.status})` }],
        },
        { source: "experiment" },
      );
    }
  }

  // 2. Meta and content rewrites: shipped with a GSC baseline, never measured. Checks get scheduled.
  for (const [file, kind] of [["meta-optimization-log.json", "meta"], ["content-optimization-log.json", "content"]]) {
    const f = join(siteDir, file);
    if (!existsSync(f)) continue;
    for (const e of JSON.parse(readFileSync(f, "utf8"))) {
      const target = `${siteUrl}/blog/${e.slug}`;
      const day = (e.date ?? "").slice(0, 10);
      const coveredByExperiment = ledger.actions.some((x) => x.source === "experiment" && x.target && normUrl(x.target) === normUrl(target) && x.doneAt && Math.abs(new Date(x.doneAt) - new Date(day)) <= 3 * 86_400_000);
      if (coveredByExperiment) {
        counts[`${kind}-log:covered by an experiment`] = (counts[`${kind}-log:covered by an experiment`] ?? 0) + 1;
        continue;
      }
      add(
        {
          sourceRef: `${file}:${e.slug}:${e.date}`,
          kind,
          tactic: kind === "meta" ? "title-and-description" : "refresh",
          attemptOf: day,
          title: `${kind === "meta" ? "Meta rewrite" : "Content refresh"}: ${e.title ?? e.slug}`,
          target,
          why: e.reasoning ?? e.signal ?? e.prescription ?? null,
          status: "done",
          doneAt: (e.date ?? "").slice(0, 10) || null,
          change: { what: kind === "meta" ? `excerpt/title rewrite (${e.classification ?? e.recommendation ?? ""})` : `sections added ${JSON.stringify(e.sectionsAdded ?? []).slice(0, 200)}` },
          baseline: e.gscAtOptimization ? { at: (e.date ?? "").slice(0, 10), source: "GSC at optimization", metrics: e.gscAtOptimization } : null,
          history: [{ at: new Date().toISOString(), event: "imported", by: "engine", note: file }],
        },
        { source: kind === "meta" ? "meta-log" : "content-log" },
      );
    }
  }
  await saveLedger(ledger);
  console.log(JSON.stringify({ site, actions: ledger.actions.length, counts }, null, 2));
}

// ---- Check: score due AEO checks against a newer analysis run ---------------------------------
async function check() {
  const ledger = await loadLedger();
  const runDir = arg("run");
  const reads = runDir && existsSync(join(runDir, "answers-read.json")) ? JSON.parse(readFileSync(join(runDir, "answers-read.json"), "utf8")) : null;
  const claims = runDir && existsSync(join(runDir, "claims.json")) ? JSON.parse(readFileSync(join(runDir, "claims.json"), "utf8")) : [];
  const runDate = reads?.[0]?.observedAt?.slice(0, 10) ?? today();
  const due = ledger.actions.flatMap((a) => (a.checks ?? []).filter((c) => c.verdict === "pending" && c.due <= runDate).map((c) => ({ a, c })));
  let scored = 0;
  await pool(due, 4, async ({ a, c }) => {
    const m = {};
    // Outreach and community: does the target page name us now? (1 Firecrawl credit)
    if (["outreach", "community"].includes(a.kind) && a.target) {
      const page = await scrapeMarkdown(a.target);
      m.targetNamesUs = ownNameRe.test(page.markdown ?? "");
      if (m.targetNamesUs && a.status === "sent") (a.status = "verified"), event(a, "verified", "the page now names us");
    }
    // Our position on the action's target prompts in the newer run.
    if (reads && (a.promptIds?.length || a.prompts?.length)) {
      const rows = reads.filter((r) => (r.canonicalPromptId && a.promptIds?.includes(r.canonicalPromptId)) || a.prompts?.includes(r.prompt));
      if (rows.length) {
        const pct = (n) => Math.round((1000 * n) / rows.length) / 10;
        Object.assign(m, { answers: rows.length, namedPct: pct(rows.filter((r) => r.ownNamed).length), recommendedPct: pct(rows.filter((r) => r.ownRecommended).length), ownCitedPct: pct(rows.filter((r) => r.ownCited).length) });
      }
    }
    // Accuracy: is the wrong claim still being made?
    if (a.kind === "accuracy" && a.claimPhrases?.length) {
      const still = claims.filter((x) => ["wrong", "outdated"].includes(x.verdict) && a.claimPhrases.some((p) => x.claim.toLowerCase().includes(p)));
      m.wrongClaimAnswers = still.reduce((n, x) => n + (x.answerIds?.length ?? 0), 0);
    }
    if (!Object.keys(m).length) return;
    c.at = runDate;
    c.metrics = m;
    c.verdict = verdict(a, m);
    scored++;
    if (c.verdict !== "inconclusive" && c === a.checks.findLast((x) => x.verdict !== "pending")) a.outcome = c.verdict;
    event(a, "checked", `${c.window}: ${c.verdict}`);
  });
  await saveLedger(ledger);
  console.log(JSON.stringify({ site, run: runDir, due: due.length, scored }, null, 2));
}

/** Noise-aware: a rate needs enough answers and a real move before it counts. */
function verdict(a, m) {
  if (a.kind === "accuracy" && typeof m.wrongClaimAnswers === "number") {
    const before = a.baseline?.metrics?.wrongClaimAnswers;
    if (before == null) return "inconclusive";
    if (m.wrongClaimAnswers === 0 || m.wrongClaimAnswers <= before / 2) return "worked";
    if (m.wrongClaimAnswers > before) return "worse";
    return "no_effect";
  }
  if (m.targetNamesUs === true && ["outreach", "community"].includes(a.kind) && m.answers == null) return "worked";
  const b = a.baseline?.metrics;
  if (!b || m.answers == null || m.answers < 12) return "inconclusive";
  const d = (m.recommendedPct ?? 0) - (b.recommendedPct ?? 0) + ((m.namedPct ?? 0) - (b.namedPct ?? 0)) / 2;
  if (d >= 15) return "worked";
  if (d <= -15) return "worse";
  if (Math.abs(d) < 8) return "no_effect";
  return "inconclusive";
}

// ---- Check SEO: the engine's check-meta (GSC, equal windows, site CTR as control) ---------------
// Run from a checkout that has the engine's .env and dependencies (--engine-dir, default this one).
async function checkSeo() {
  const { execFileSync } = await import("node:child_process");
  const cwd = arg("engine-dir", ENGINE);
  const txt = execFileSync("npx", ["tsx", "intelligence/commands/check-meta.ts", "--site", site, "--min-days", "14"], { cwd, encoding: "utf8", maxBuffer: 20e6 }).replace(/\x1b\[[0-9;]*m/g, "");
  const ledger = await loadLedger();
  const vmap = { IMPROVED: "worked", DECLINED: "worse", FLAT: "no_effect" };
  let updated = 0;
  for (const b of txt.split(/\n(?=\S[^\n]*\n  Slug: )/)) {
    const slugM = b.match(/Slug: (\S+)/), clock = b.match(/Clock: (\d{4}-\d\d-\d\d)/), v = b.match(/→ (IMPROVED|DECLINED|FLAT)/);
    if (!slugM || !clock || !v) continue;
    const row = (n) => b.match(new RegExp(`${n}\\s+([\\d.,%-]+)\\s+([\\d.,%-]+)\\s+([+-][\\d.,%]+)`))?.slice(1, 4) ?? null;
    const net = Number(b.match(/net page effect ([+-][\d.]+) pp/)?.[1]);
    const a = ledger.actions.find((x) => x.kind === "meta" && x.target?.replace(/\/$/, "").endsWith(`/${slugM[1]}`) && (!x.doneAt || Math.abs(new Date(x.doneAt) - new Date(clock[1])) <= 3 * 86_400_000));
    if (!a) continue;
    const verdictNow = vmap[v[1]];
    const done = (a.checks ?? []).find((c) => c.note?.startsWith("check-meta"));
    const chk = { window: "28d before vs 28d after", at: today(), verdict: verdictNow, metrics: { impressions: row("Impressions"), clicks: row("Clicks"), ctr: row("CTR"), position: row("Position"), netPageEffectCtrPp: net }, note: "check-meta (GSC, equal windows, site CTR as control)" };
    a.checks = [chk, ...(a.checks ?? []).filter((c) => c !== done && !(c.verdict === "pending"))];
    a.outcome = verdictNow;
    event(a, "checked", `check-meta: ${v[1]} (net CTR effect ${net} pp)`);
    updated++;
  }
  await saveLedger(ledger);
  console.log(JSON.stringify({ site, updated }, null, 2));
}

// ---- Sync: the ontology's decisions become tracked actions -----------------------------------------
// `npm run intelligence` builds sites/<site>/ontology/derived/decisions.json from every source (SEO,
// social, Reddit, competitors, ads, attribution, AEO) and has already held back anything the
// ledger tracks, waits on, or saw fail. This adds what is left as suggestions, so one list holds it all.
// With --run <analysis dir> it first makes that run's seed the latest and rebuilds decisions.json, so
// one command takes a fresh AEO run all the way into the ledger (the weekly run calls it this way).
async function syncOntology() {
  const f = join(siteDir, "ontology", "derived", "decisions.json");
  const runDir = arg("run", "");
  if (runDir) {
    const runSeed = join(runDir, "ontology-seed.json");
    if (!existsSync(runSeed)) throw new Error(`no ontology-seed.json in ${runDir}: run analyze.mjs on it first`);
    mkdirSync(join(siteDir, "aeo-runs"), { recursive: true });
    writeFileSync(join(siteDir, "aeo-runs", "latest.json"), readFileSync(runSeed, "utf8"));
    const [{ actions }, learned] = await Promise.all([loadLedger(), store.loadLearnings(site)]);
    const { report: built } = buildIntelligence({ siteId: site, ledger: { actions, learned } });
    console.error(`rebuilt decisions from ${runDir}: ${built.decisions.length} decisions, seeds: ${built.seedsLoaded.join(", ")}`);
  }
  if (!existsSync(f)) throw new Error("no decisions.json: run `npm run intelligence -- --site " + site + "` first, or pass --run <analysis dir>");
  const report = JSON.parse(readFileSync(f, "utf8"));
  const minScore = Number(arg("min-score", "0.45"));
  const ledger = await loadLedger();
  const res = { added: [], updated: 0, skipped: 0, refused: 0, drafted: 0 };
  // The AEO analysis writer's drafts (copy, pitch text) for the run the decisions came from,
  // attached to the decision on the same page and kind. Drafts never create actions.
  const seedFile = join(siteDir, "aeo-runs", "latest.json");
  const seedSource = existsSync(seedFile) ? JSON.parse(readFileSync(seedFile, "utf8")).source : null;
  const draftsFile = seedSource ? join(ENGINE, seedSource, "actions.json") : null;
  const drafts = draftsFile && existsSync(draftsFile) ? JSON.parse(readFileSync(draftsFile, "utf8")) : [];
  const c = canonFor(site);
  const draftFor = (kind, target) => target && drafts.find((x) => (kindOf(currentTactic(x.kind, x.tactic)) ?? x.kind) === kind && x.target && canonPage(c, x.target) === target);
  // At most N new actions per tactic per run, best first: a suggestion nobody will get to is noise.
  // Only additions count against the cap; work already in the ledger is updated whatever its rank.
  const maxPer = Number(arg("max-per-kind", "8"));
  const dry = flag("dry-run");
  const inputOf = (d) => ({
    sourceRef: d.id,
    kind: d.kind,
    tactic: d.tactic,
    title: d.title,
    target: d.target ?? null,
    promptIds: d.promptIds ?? [],
    subjectId: d.subjectId,
    intent: d.intent,
    misconceptions: d.subjectId?.startsWith("misconception:") ? [d.subjectId.slice(14)] : undefined,
    why: d.reasons?.[0] ?? null,
    evidence: [...(d.reasons ?? []), ...(d.evidence ?? []).map((e) => `(${e.source}) ${e.summary}`)],
    impact: d.score >= 0.7 ? "high" : d.score >= 0.45 ? "medium" : "low",
    score: d.score,
    driver: d.driver,
  });
  res.folded = 0;
  res.capped = 0;
  // Suggestions whose reason is gone: a pitch to a page that is not a list we can join (any more),
  // a reply in a thread that no longer takes replies. Only untouched suggestions; sent work stays.
  res.retired = [];
  const seedPages = existsSync(seedFile) ? JSON.parse(readFileSync(seedFile, "utf8")).pages ?? [] : [];
  const pageOf = new Map(seedPages.map((p) => [p.url, p]));
  for (const a of ledger.actions.filter((x) => x.status === "suggested" && x.target && ["list-row-pitch", "disclosed-reply"].includes(x.tactic))) {
    const page = pageOf.get(a.target);
    if (!page?.live) continue;
    const why = a.tactic === "list-row-pitch" ? pitchBlocker(page, c) : replyBlocker(page);
    if (!why) continue;
    res.retired.push(`${a.id} ${a.tactic} ${a.target.slice(8, 70)}: ${why}`);
    if (!dry) (a.status = "superseded"), event(a, "superseded", `retired: ${why}`);
  }
  for (const { d, step } of planSync(report.decisions, { existingFor: (d) => findSame(ledger, inputOf(d)), minScore, maxPer })) {
    if (step === "skip") {
      res.skipped++;
      continue;
    }
    if (step === "cap") {
      res.capped++;
      continue;
    }
    if (step === "fold") {
      // More evidence for work already in the ledger (a keyword gap on an intent with a page planned).
      const a = ledger.actions.find((x) => x.id === d.ledger.actionId);
      if (!a) continue;
      const lines = [...(d.reasons ?? []), ...(d.evidence ?? []).map((e) => `(${e.source}) ${e.summary}`)].filter((l) => !(a.evidence ?? []).includes(l));
      if (lines.length && !dry) (a.evidence = [...(a.evidence ?? []), ...lines]), event(a, "evidence-added", `from ${d.type} (${report.generatedAt})`);
      res.folded++;
      continue;
    }
    if (dry) {
      if (step === "add") res.added.push(`(dry run) [${d.kind}/${d.tactic}] ${d.title}`);
      else res.updated++;
      continue;
    }
    const r = upsert(ledger, inputOf(d), { source: `ontology:${d.type}`, runRef: report.generatedAt });
    if (r.result === "added") res.added.push(`${r.action.id} [${d.kind}/${d.tactic}] ${d.title}`);
    else if (r.result === "updated") res.updated++;
    else res.refused++;
    const draft = draftFor(d.kind, r.action.target);
    if (draft && ["added", "updated"].includes(r.result)) (r.action.draft = { title: draft.title, why: draft.why, details: draft.details, from: seedSource }), res.drafted++;
  }
  for (const a of staleSuggestions(ledger, report, inputOf)) {
    const why = "the latest decisions no longer back it";
    res.retired.push(`${a.id} ${a.tactic} ${(a.target ?? "").slice(8, 70)}: ${why}`);
    if (!dry) (a.status = "superseded"), event(a, "superseded", `retired: ${why}`);
  }
  if (!dry) await saveLedger(ledger);
  console.log(JSON.stringify({ site, dryRun: dry, decisions: report.decisions.length, heldBackByLedger: report.suppressed?.length ?? 0, added: res.added.length, updated: res.updated, foldedAsEvidence: res.folded, overTheCapThisRun: res.capped, retired: res.retired, withDraftCopy: res.drafted, skippedBelowScoreOrInformational: res.skipped, refused: res.refused }, null, 2));
  for (const x of res.added) console.log("  + " + x);
  const unprioritized = ledger.actions.filter((a) => OPEN.includes(a.status) && !a.priority).length;
  if (!dry && unprioritized) console.log(`${unprioritized} open action(s) have no quadrant yet: npx tsx decisions/ledger/ledger.mjs prioritize --site ${site}`);
}

// ---- Migrate and validate: everything on canonical ids --------------------------------------------
async function migrate() {
  const ledger = await loadLedger();
  const c = canonFor(ledger.site ?? site);
  const dry = flag("dry-run");
  const report = { moved: 0, rehomed: [], merged: [], offTopic: [], folded: [], attempts: 0 };
  for (const a of ledger.actions) {
    const before = a.history?.find((h) => h.event === "target-canonicalized")?.note?.split(" → ")[0] ?? a.target;
    if (before && !a.originalTarget && normUrl(before) !== a.target) a.originalTarget = normUrl(before);
    const was = `${a.kind}/${a.tactic}`;
    // "Make the case at the top" was filed as a page_edit fact-box; a fact box against a wrong claim is accuracy.
    if (a.kind === "page_edit" && a.tactic === "fact-box" && !a.misconceptions?.length && !matchMisconceptions(c, `${a.title} ${a.why ?? ""}`).length) a.tactic = "direct-answer-opener";
    delete a.subject;
    canonicalize(ledger.site ?? site, a);
    if (`${a.kind}/${a.tactic}` !== was) report.rehomed.push(`${a.id} ${was} → ${a.kind}/${a.tactic}`), event(a, "rehomed", `${was} → ${a.kind}/${a.tactic} (one kind per tactic)`);
    if (before && a.target !== normUrl(before) && !a.history?.some((h) => h.event === "target-canonicalized")) report.moved++, event(a, "target-canonicalized", `${before} → ${a.target}`);
    a.key = actionKey(a); // the id stays: it is the action's name, not a hash to recompute
  }

  // The same work twice: keep one action (the furthest along, then the general one, then the
  // oldest) and mark the others superseded by it, carrying their pages, prompts and evidence over.
  const rank = { verified: 0, done: 1, sent: 2, in_progress: 3, suggested: 4 };
  const groups = new Map();
  for (const a of ledger.actions) if (!CLOSED.includes(a.status)) groups.set(a.key, [...(groups.get(a.key) ?? []), a]);
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const shipped = list.filter((a) => a.doneAt);
    if (shipped.length === list.length) {
      // Separate shipped attempts of the same work: each keeps its own result.
      for (const a of shipped.slice(1)) if (!a.attemptOf) (a.attemptOf = a.doneAt), (a.key = actionKey(a)), report.attempts++;
      continue;
    }
    const sorted = [...list].sort((x, y) => (rank[x.status] ?? 9) - (rank[y.status] ?? 9) || (x.target ? 1 : 0) - (y.target ? 1 : 0) || (x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : 0));
    const keep = sorted[0];
    for (const a of sorted.slice(1)) {
      if (a.doneAt) continue; // never close shipped work
      const pages = [a.target, ...(a.alsoOn ?? [])].filter((t) => t && t !== keep.target);
      if (pages.length) keep.alsoOn = [...new Set([...(keep.alsoOn ?? []), ...pages])];
      keep.promptIds = [...new Set([...(keep.promptIds ?? []), ...(a.promptIds ?? [])])];
      keep.misconceptions = [...new Set([...(keep.misconceptions ?? []), ...(a.misconceptions ?? [])])];
      if (!keep.misconceptions.length) delete keep.misconceptions;
      keep.evidence = [...new Set([...(keep.evidence ?? []), ...(a.evidence ?? [])])];
      keep.mergedFrom = [...new Set([...(keep.mergedFrom ?? []), a.id])];
      a.status = "superseded";
      a.supersededBy = keep.id;
      event(a, "superseded", `same work as ${keep.id} (${keep.subject}, ${keep.tactic})`);
      event(keep, "merged", `${a.id}: ${a.title.slice(0, 100)}`);
      report.merged.push(`${a.id} → ${keep.id}  ${keep.kind}/${keep.tactic} ${keep.subject}`);
    }
  }

  // Keyword gaps from before keywords had an intent group: off-topic ones go; the rest join the
  // new page already planned for their intent group, if there is one.
  for (const a of ledger.actions.filter((x) => x.source === "ontology:keyword-gap")) {
    const kw = a.title.match(/[“"]([^”"]+)[”"]/)?.[1];
    const fit = kw ? c.keywords.get(keywordDedupeKey(kw)) : null;
    if (!fit) continue;
    const ours = fit.fit === "ours-no-group";
    // A gap closed earlier as off-topic that is now read as about us: note it once, keep it closed.
    if (a.status === "superseded" && ours && !a.history?.some((h) => h.event === "reclassified")) {
      event(a, "reclassified", "about us, but no intent group covers it yet (ontology/maps/keywords-review.md); stays closed until a group exists");
      continue;
    }
    if (a.status !== "suggested") continue;
    if (fit.intent === null) {
      a.status = "superseded";
      event(a, "superseded", ours ? "about us, but no intent group covers it yet (keywords-review.md)" : `off-topic keyword (${fit.reason})`);
      report.offTopic.push(`${a.id} “${kw}”: ${ours ? "ours, no group" : "off-topic"}`);
      continue;
    }
    const host = ledger.actions.find((x) => x !== a && x.kind === "new_page" && x.subject === `intent:${fit.intent}` && ["suggested", "in_progress"].includes(x.status) && x.source !== "ontology:keyword-gap");
    if (host) {
      host.evidence = [...new Set([...(host.evidence ?? []), ...(a.evidence ?? [])])];
      host.mergedFrom = [...new Set([...(host.mergedFrom ?? []), a.id])];
      a.status = "superseded";
      a.supersededBy = host.id;
      event(a, "superseded", `search demand for ${host.id} (same intent group: ${fit.intent})`);
      event(host, "evidence-added", `${a.id}: search demand “${kw}”`);
      report.folded.push(`${a.id} “${kw}” → ${host.id}`);
    }
  }
  // After the merges: a kept action may now span more pages.
  for (const a of ledger.actions) applyExecution(a, execOpts());
  if (!dry) await saveLedger(ledger);
  console.log(
    JSON.stringify(
      {
        site,
        dryRun: dry,
        actions: ledger.actions.length,
        targetsMovedToCanonical: report.moved,
        rehomed: report.rehomed,
        merged: report.merged,
        offTopicKeywords: report.offTopic,
        keywordGapsFolded: report.folded,
        shippedAttemptsSeparated: report.attempts,
        open: ledger.actions.filter((a) => OPEN.includes(a.status)).length,
      },
      null,
      2,
    ),
  );
}
// ---- Tag: which named misconception each accuracy action corrects ------------------------------
// The phrase matcher looks for the wrong claim ("descale every week"); an action that states the truth ("descale
// monthly") never matches it. The classifier reads title and why and answers when it is sure. Run migrate after.
async function tag() {
  const ledger = await loadLedger();
  const c = canonFor(ledger.site ?? site);
  const todo = ledger.actions.filter((a) => a.kind === "accuracy" && !a.misconceptions?.length);
  const tags = await tagMisconceptions(todo.map((a) => ({ title: a.title, why: a.why })), c, ledger.site ?? site);
  const tagged = [];
  todo.forEach((a, i) => {
    if (!tags[i].length) return;
    a.misconceptions = tags[i];
    event(a, "tagged", `misconception ${tags[i].join(", ")}`);
    tagged.push(`${a.id} → ${tags[i].join(", ")}  ${a.title.slice(0, 70)}`);
  });
  if (!flag("dry-run")) await saveLedger(ledger);
  console.log(JSON.stringify({ site, accuracyWithoutMisconception: todo.length, tagged }, null, 2));
}

const STATUSES = ["suggested", "in_progress", "sent", "done", "verified", "dismissed", "superseded"];
const OUTCOMES = [null, "worked", "no_effect", "worse", "inconclusive"];
async function validate() {
  const ledger = await loadLedger();
  const c = canonFor(ledger.site ?? site);
  const problems = [];
  for (const a of ledger.actions) {
    const p = [];
    if (!TACTICS[a.kind]) p.push(`unknown kind "${a.kind}"`);
    else if (a.tactic && !TACTICS[a.kind].includes(a.tactic)) p.push(`tactic "${a.tactic}" belongs to ${kindOf(a.tactic) ?? "no kind (not in the vocabulary)"}, not ${a.kind}`);
    if (!a.tactic) p.push("no tactic");
    if (!a.subject) p.push("no subject (run migrate)");
    else if (a.subject !== subjectOf(c, a)) p.push(`subject ${a.subject} is stale: now ${subjectOf(c, a)} (run migrate)`);
    if (!STATUSES.includes(a.status)) p.push(`unknown status "${a.status}"`);
    if (!OUTCOMES.includes(a.outcome ?? null)) p.push(`unknown outcome "${a.outcome}"`);
    if (!a.execution) p.push("no execution category (run classify)");
    else if (!EXECUTIONS[a.execution]) p.push(`unknown execution "${a.execution}"`);
    if (a.priority && !PRIORITIES[a.priority]) p.push(`unknown priority "${a.priority}"`);
    if (a.target && canonPage(c, a.target) !== a.target) p.push(`target is an alias of ${canonPage(c, a.target)}`);
    p.push(...validateLabels(c, { promptIds: a.promptIds, misconceptions: a.misconceptions }));
    if (a.unresolvedPrompts?.length) p.push(`${a.unresolvedPrompts.length} prompt(s) not in the registry (add them or fix the wording)`);
    if (p.length) problems.push({ id: a.id, title: a.title.slice(0, 80), problems: p });
  }
  for (const x of problems) console.log(`${x.id}  ${x.title}\n   - ${x.problems.join("\n   - ")}`);
  console.log(`${problems.length} of ${ledger.actions.length} actions have problems`);
  process.exitCode = problems.some((x) => x.problems.some((m) => !m.includes("not in the registry"))) ? 1 : 0;
}

// ---- Classify: who or what carries each action out (fixed rule, execution.mjs) ----------------------
async function classify() {
  const ledger = await loadLedger();
  const changed = [];
  for (const a of ledger.actions) {
    const was = a.execution;
    if (applyExecution(a, execOpts())) changed.push(`${a.id} ${was ?? "(none)"} → ${a.execution}${a.executionParts ? ` [${a.executionParts.join(", ") || "pages not named"}]` : ""}  ${a.title.slice(0, 70)}`);
  }
  if (!flag("dry-run")) await saveLedger(ledger);
  const count = (xs) => Object.fromEntries(Object.entries(Object.groupBy(xs, (a) => a.execution)).map(([k, v]) => [k, v.length]).sort((x, y) => y[1] - x[1]));
  console.log(JSON.stringify({ site, dryRun: flag("dry-run"), changed: changed.length, all: count(ledger.actions), open: count(ledger.actions.filter((a) => OPEN.includes(a.status))) }, null, 2));
  for (const x of changed) console.log("  " + x);
}

// ---- Prioritize: an agent puts each open action in one of four urgent/important quadrants ----------
// Judgement, not a rule: it weighs the evidence, the tactic's track record and what goes stale if it
// waits. By default only open actions without a quadrant are judged (the rest are shown as context so
// the scale stays the same); --all re-judges every open one. A quadrant a person set is never changed.
async function prioritize() {
  const ledger = await loadLedger();
  const dry = flag("dry-run");
  const open = ledger.actions.filter((a) => OPEN.includes(a.status));
  const todo = open.filter((a) => a.priorityBy !== "person" && (flag("all") || !a.priority));
  if (!todo.length) return console.log(JSON.stringify({ site, judged: 0, note: "every open action has a quadrant (pass --all to re-judge)" }, null, 2));
  const variant = arg("variant", DEFAULT_VARIANT);
  if (!VARIANTS.includes(variant)) throw new Error(`--variant must be one of: ${VARIANTS.join(", ")}`);
  const results = await judge({ askJson, model: MODELS.judge, site, siteDir, learnings: await store.loadLearnings(site), today: today(), todo, open, variant });
  const set = [], missing = [];
  for (const a of todo) {
    const r = results.find((x) => x.id === a.id);
    if (!r || !PRIORITIES[r.priority]) {
      missing.push(a.id);
      continue;
    }
    const was = a.priority;
    if (!dry) {
      a.priority = r.priority;
      a.priorityReason = r.reason;
      if (Number.isFinite(r.rank)) a.priorityRank = r.rank;
      else delete a.priorityRank;
      a.priorityBy = `agent:${MODELS.judge}`;
      a.priorityAt = today();
      if (was !== r.priority) event(a, "prioritized", `${was ? `${was} → ` : ""}${r.priority}: ${r.reason}`, undefined, `agent:${MODELS.judge}`);
    }
    set.push({ id: a.id, priority: r.priority, rank: r.rank, was, reason: r.reason, title: a.title });
  }
  if (!dry) await saveLedger(ledger);
  const counts = Object.fromEntries(Object.keys(PRIORITIES).map((k) => [k, set.filter((x) => x.priority === k).length]));
  console.log(JSON.stringify({ site, dryRun: dry, judged: set.length, notReturned: missing, counts }, null, 2));
  for (const k of Object.keys(PRIORITIES)) {
    const rows = set.filter((x) => x.priority === k).sort((x, y) => (x.rank ?? 99) - (y.rank ?? 99));
    if (!rows.length) continue;
    console.log(`\n${PRIORITIES[k]} (${rows.length})`);
    for (const x of rows) console.log(`  ${x.id}${x.was && x.was !== x.priority ? ` (was ${x.was})` : ""}  ${x.title.slice(0, 90)}\n      ${x.reason}`);
  }
}

/** A person's call on an action's execution category or quadrant; the rule and the agent leave it alone. */
async function setFields() {
  const ledger = await loadLedger();
  const a = ledger.actions.find((x) => x.id === arg("id"));
  if (!a) throw new Error(`no action ${arg("id")}`);
  const ex = arg("execution"), pr = arg("priority");
  if (!ex && !pr) throw new Error("pass --execution and/or --priority");
  if (ex && !EXECUTIONS[ex]) throw new Error(`--execution must be one of: ${Object.keys(EXECUTIONS).join(", ")}`);
  if (pr && !PRIORITIES[pr]) throw new Error(`--priority must be one of: ${Object.keys(PRIORITIES).join(", ")}`);
  const by = arg("by", "person");
  if (ex) {
    a.execution = ex;
    a.executionBy = "person";
    if (ex === "mixed" && arg("parts")) a.executionParts = arg("parts").split(",").map((x) => x.trim());
    else delete a.executionParts;
    event(a, "execution-set", `${ex}${arg("note") ? `: ${arg("note")}` : ""}`, undefined, by);
  }
  if (pr) {
    a.priority = pr;
    a.priorityBy = "person";
    a.priorityAt = today();
    a.priorityReason = arg("note") ?? null;
    event(a, "prioritized", `${pr}${arg("note") ? `: ${arg("note")}` : ""}`, undefined, by);
  }
  a.updatedAt = today();
  await saveLedger(ledger);
  console.log(`${a.id} → ${[ex && `execution ${ex}`, pr && `priority ${pr}`].filter(Boolean).join(", ")} (set by a person; the rule and the agent will not change it)`);
}

// ---- Learn: what works, what to stop repeating ---------------------------------------------------
// A check is confounded when a site-wide event (events.json) falls inside its before/after windows.
function confounds(a) {
  const f = join(siteDir, "events.json");
  if (!existsSync(f) || !a.doneAt || !a.outcome || Number.isNaN(new Date(a.doneAt).getTime())) return [];
  const days = Math.max(28, ...(a.checks ?? []).map((c) => Number(String(c.window).match(/(\d+)/)?.[1] ?? 0)));
  const lo = addDays(a.doneAt, -days), hi = addDays(a.doneAt, days);
  return JSON.parse(readFileSync(f, "utf8")).events.filter((e) => e.to >= lo && e.from <= hi).map((e) => `${e.from}: ${e.what}`);
}

async function learn() {
  const ledger = await loadLedger();
  for (const a of ledger.actions) a.confoundedBy = confounds(a);
  const by = {};
  for (const a of ledger.actions) {
    const k = `${a.kind}:${a.tactic ?? "?"}`;
    const t = (by[k] ??= { kind: a.kind, tactic: a.tactic, total: 0, open: 0, shipped: 0, worked: 0, no_effect: 0, worse: 0, inconclusive: 0, confounded: 0, awaitingCheck: 0, examples: [] });
    t.total++;
    if (OPEN.includes(a.status)) t.open++;
    if (a.doneAt || a.status === "verified") t.shipped++;
    if (a.outcome && a.confoundedBy.length) t.confounded++;
    else if (a.outcome) t[a.outcome]++;
    else if (a.doneAt) t.awaitingCheck++;
    if (a.outcome && t.examples.length < 3) t.examples.push({ id: a.id, title: a.title, outcome: a.outcome });
  }
  const tactics = Object.values(by).map((t) => ({ ...t, judged: t.worked + t.no_effect + t.worse, workedRate: t.worked + t.no_effect + t.worse ? Math.round((100 * t.worked) / (t.worked + t.no_effect + t.worse)) : null })).sort((a, b) => (b.workedRate ?? -1) - (a.workedRate ?? -1) || b.shipped - a.shipped);
  const doNotRepeat = ledger.actions.filter((a) => ["no_effect", "worse"].includes(a.outcome) && !a.confoundedBy.length).map((a) => ({ subject: a.subject, target: a.target, originalTarget: a.originalTarget ?? a.target, kind: a.kind, tactic: a.tactic, outcome: a.outcome, id: a.id, title: a.title }));
  const upcoming = ledger.actions.flatMap((a) => (a.checks ?? []).filter((c) => c.verdict === "pending").map((c) => ({ due: c.due, window: c.window, id: a.id, title: a.title }))).sort((a, b) => (a.due < b.due ? -1 : 1));
  // Notes a person can read: patterns across outcomes, grounded in the ledger only.
  const judged = ledger.actions.filter((a) => a.outcome);
  const notes = judged.length
    ? await askJson({
        model: MODELS.judge,
        system: `You write short learnings for a marketing team from their action ledger. Use only what the outcomes show; say when the sample is too small to conclude. An outcome with confoundedBy overlapped a site-wide event: do not credit or blame the tactic for it, but you may note the pattern. Return {"learnings":[{"learning":"one sentence","evidence":"action ids and numbers","confidence":"low|medium|high","tryNext":"one concrete different approach, or null"}]}.`,
        user: JSON.stringify(judged.map((a) => ({ id: a.id, kind: a.kind, tactic: a.tactic, title: a.title, doneAt: a.doneAt, change: a.change?.what, baseline: a.baseline?.metrics, checks: a.checks?.map((c) => ({ window: c.window, verdict: c.verdict, metrics: c.metrics, note: c.note })), outcome: a.outcome, confoundedBy: a.confoundedBy }))).slice(0, 60000),
        maxTokens: 4000,
      }).catch(() => ({ learnings: [] }))
    : { learnings: [] };
  const out = { site, at: today(), totals: { actions: ledger.actions.length, open: ledger.actions.filter((a) => OPEN.includes(a.status)).length, shipped: ledger.actions.filter((a) => a.doneAt || a.status === "verified").length, judged: judged.length }, tactics, doNotRepeat, upcoming, learnings: notes.learnings ?? [] };
  const md = [
    `# ${site}: what we have learned (${out.at})`,
    ``,
    `${out.totals.actions} actions tracked: ${out.totals.open} open, ${out.totals.shipped} shipped, ${out.totals.judged} with a measured outcome.`,
    ``,
    `## Learnings`,
    ``,
    ...(out.learnings.length ? out.learnings.map((l) => `- ${l.learning} (${l.confidence}; ${l.evidence})${l.tryNext ? ` Next: ${l.tryNext}` : ""}`) : ["- Nothing measured yet."]),
    ``,
    `## Tactics`,
    ``,
    `| Kind | Tactic | Shipped | Worked | No effect | Worse | Inconclusive | Confounded | Waiting for a check | Worked rate (clean results) |`,
    `|---|---|---|---|---|---|---|---|---|---|`,
    ...tactics.map((t) => `| ${t.kind} | ${t.tactic ?? "?"} | ${t.shipped} | ${t.worked} | ${t.no_effect} | ${t.worse} | ${t.inconclusive} | ${t.confounded} | ${t.awaitingCheck} | ${t.workedRate == null ? "—" : `${t.workedRate}% of ${t.judged}`} |`),
    ``,
    `## Do not repeat as-is (${doNotRepeat.length})`,
    ``,
    ...(doNotRepeat.length ? doNotRepeat.map((d) => `- ${d.kind}/${d.tactic} on ${d.target ?? d.title}: ${d.outcome}. Try a different tactic, and say how it differs.`) : ["- None yet."]),
    ``,
    `## Next checks`,
    ``,
    ...upcoming.slice(0, 25).map((u) => `- ${u.due} (${u.window}): ${u.title}`),
  ];
  await store.saveLearnings(site, out, md.join("\n") + "\n");
  // A readable copy for this machine (git-ignored); the database row is what the ontology and prioritize read.
  writeFileSync(join(siteDir, "learnings.md"), md.join("\n") + "\n");
  console.log(JSON.stringify(out.totals, null, 2));
}

// ---- List and mark ---------------------------------------------------------------------------------
/** Best first: the person's priority when `prioritize` set one, then the decision's impact and score, then the oldest. */
export function byRank(x, y) {
  const order = Object.keys(PRIORITIES);
  const p = (a) => (a.priority && order.includes(a.priority) ? order.indexOf(a.priority) : order.length);
  const i = (a) => ({ high: 0, medium: 1, low: 2 })[a.impact] ?? 3;
  return p(x) - p(y) || i(x) - i(y) || (y.score ?? 0) - (x.score ?? 0) || String(x.createdAt ?? "").localeCompare(String(y.createdAt ?? ""));
}
/** What drove an action: AEO, SEO or AEO + SEO; manual for work logged by hand; - before the first sync that recorded it. */
export function driverLabel(a) {
  return DRIVER_LABEL[a.driver] ?? (a.source === "manual" ? "manual" : "-");
}
async function list() {
  const ledger = await loadLedger();
  const s = arg("status");
  const rows = ledger.actions
    .filter((a) => !s || (s === "open" ? OPEN.includes(a.status) : a.status === s))
    .filter((a) => !flag("due") || (a.checks ?? []).some((c) => c.verdict === "pending" && c.due <= today()))
    .filter((a) => !arg("execution") || a.execution === arg("execution"))
    .filter((a) => !arg("priority") || a.priority === arg("priority"))
    .sort(byRank);
  for (const a of rows) console.log(`${a.id}  ${a.status.padEnd(11)} ${(a.priority ?? a.impact ?? "-").padEnd(24)} ${driverLabel(a).padEnd(10)} ${(a.execution ?? "-").padEnd(25)} ${a.kind}/${a.tactic ?? "?"}  ${a.title.slice(0, 90)}`);
  console.log(`${rows.length} of ${ledger.actions.length}`);
}
async function mark() {
  const ledger = await loadLedger();
  const a = ledger.actions.find((x) => x.id === arg("id"));
  if (!a) throw new Error(`no action ${arg("id")}`);
  const status = arg("status");
  const date = arg("date", today());
  a.status = status;
  a.updatedAt = today();
  if (arg("what")) a.change = { ...(a.change ?? {}), what: arg("what"), at: date };
  if (status === "done" && !a.doneAt) (a.doneAt = date), schedule(a);
  if (status === "sent" && !a.checks.length) a.checks = CHECK_DAYS.outreach.map((d) => ({ window: `+${d}d`, due: addDays(date, d), verdict: "pending" }));
  event(a, status, arg("what") ?? arg("note"), new Date().toISOString(), arg("by", "owner"));
  await saveLedger(ledger);
  console.log(`${a.id} → ${status}${a.checks?.length ? `; checks due ${a.checks.map((c) => c.due).join(", ")}` : ""}`);
}
/**
 * How a hand-logged entry meets the work already in the ledger (it changes `input` in place):
 * - The same work already shipped: this is a new attempt with its own checks and result, so it
 *   gets `attemptOf` and a new action. Merging it would overwrite the shipped action's why,
 *   evidence and change, and score the new edit on the old one's check dates.
 * - The same work still open: the log records doing it. The open action keeps its why and
 *   evidence; the caller appends the new why.
 */
export function prepareManual(ledger, input, date) {
  const same = findSame(ledger, input);
  if (!same || CLOSED.includes(same.status)) return { merging: false };
  if (same.doneAt) {
    input.attemptOf = date;
    return { merging: false };
  }
  delete input.why;
  delete input.evidence;
  return { merging: true };
}

/**
 * Work we started ourselves, outside any analysis (a pitch, a fix someone spotted). It goes in the
 * same ledger with the same tactic vocabulary, so the same checks run and `learn` counts it. If the
 * analysis later proposes the same work, upsert finds this action by key instead of adding another.
 */
async function logManual() {
  const ledger = await loadLedger();
  const tactic = arg("tactic");
  const kind = kindOf(tactic);
  if (!kind) throw new Error(`--tactic must be one of: ${ALL_TACTICS.join(", ")}`);
  if (!arg("title")) throw new Error("--title is required");
  const status = arg("status", "done");
  if (!STATUSES.includes(status)) throw new Error(`--status must be one of: ${STATUSES.join(", ")}`);
  const date = arg("date", today());
  const input = { kind, tactic, title: arg("title"), target: arg("target") ?? null, why: arg("why") ?? null, evidence: arg("why") ? [arg("why")] : [], createdAt: date };
  const { merging } = prepareManual(ledger, input, date);
  const r = upsert(ledger, input, { source: "manual" });
  const a = r.action;
  if (!["added", "updated"].includes(r.result)) throw new Error(`${a.id}: ${r.result}`);
  if (merging && arg("why")) a.evidence = [...(a.evidence ?? []), arg("why")];
  if (r.result === "added") a.history = [];
  a.status = status;
  if (arg("what")) a.change = { ...(a.change ?? {}), what: arg("what"), at: date };
  if (["done", "verified"].includes(status) && !a.doneAt) (a.doneAt = date), schedule(a);
  if (status === "sent" && !a.checks.length) a.checks = CHECK_DAYS.outreach.map((d) => ({ window: `+${d}d`, due: addDays(date, d), verdict: "pending" }));
  event(a, r.result === "added" ? `logged-${status}` : status, arg("what") ?? "logged by hand", new Date().toISOString(), arg("by", "owner"));
  await saveLedger(ledger);
  console.log(`${a.id} ${r.result} (${kind}/${tactic}) → ${status}${a.checks?.length ? `; checks due ${a.checks.map((c) => c.due).join(", ")}` : ""}`);
}

// ---- The database: schema, the one-time import from the old files, export, history --------------------
async function dbInit() {
  console.log(`schema applied (${await store.initSchema()} statements)`);
}
// One time per site: copy sites/<site>/actions.json and learnings.json (the last versions in git) into an
// empty database, then read every action back and compare.
async function dbImport() {
  const file = join(siteDir, "actions.json");
  if (!existsSync(file)) throw new Error(`${file} not found (restore it from git: git show <commit>:sites/${site}/actions.json)`);
  const ledger = await loadLedger();
  if (ledger.actions.length) throw new Error(`${site} already has ${ledger.actions.length} actions in the database; db-import only fills an empty one`);
  const fromFile = JSON.parse(readFileSync(file, "utf8")).actions;
  ledger.actions = fromFile;
  await store.saveLedger(ledger, { by: arg("by", "import"), command: "db-import" });
  const back = await loadLedger();
  const byId = new Map(back.actions.map((a) => [a.id, a]));
  const differ = fromFile.filter((a) => store.stable(a) !== store.stable(byId.get(a.id)));
  const lf = join(siteDir, "learnings.json");
  if (existsSync(lf)) await store.saveLearnings(site, JSON.parse(readFileSync(lf, "utf8")), existsSync(join(siteDir, "learnings.md")) ? readFileSync(join(siteDir, "learnings.md"), "utf8") : null);
  console.log(JSON.stringify({ site, inFile: fromFile.length, inDatabase: back.actions.length, differ: differ.map((a) => a.id), learnings: existsSync(lf) }, null, 2));
  if (differ.length || back.actions.length !== fromFile.length) throw new Error("the database copy does not match the file");
}
// The whole ledger as the old actions.json shape, for reading or a backup: --out <file> (default stdout).
async function exportLedger() {
  const ledger = await loadLedger();
  const text = JSON.stringify({ version: ledger.version, site, exportedAt: new Date().toISOString(), actions: ledger.actions }, null, 2) + "\n";
  if (arg("out")) writeFileSync(arg("out"), text), console.error(`${ledger.actions.length} actions → ${arg("out")}`);
  else process.stdout.write(text);
}
// What changed on one action, when and by whom (what `git log -p actions.json` used to show).
async function history() {
  if (!arg("id")) throw new Error("--id is required");
  const rows = await store.actionHistory(site, arg("id"));
  if (!rows.length) return console.log(`no recorded changes for ${arg("id")}`);
  for (const r of rows) {
    const keys = r.op === "update" ? [...new Set([...Object.keys(r.before ?? {}), ...Object.keys(r.after ?? {})])].filter((k) => store.stable(r.before?.[k]) !== store.stable(r.after?.[k])) : [];
    console.log(`${new Date(r.at).toISOString().slice(0, 16).replace("T", " ")}  ${r.op.padEnd(6)} ${String(r.by ?? "?").padEnd(12)} ${String(r.command ?? "").padEnd(14)} ${keys.length ? keys.join(", ") : (r.after ?? r.before)?.title ?? ""}`);
  }
}

if (process.argv[1]?.endsWith("ledger.mjs")) {
  const cmd = process.argv[2];
  if (!site && cmd !== "db-init") throw new Error("--site is required");
  if (cmd === "import") await importAll();
  else if (cmd === "check") await check();
  else if (cmd === "check-seo") await checkSeo();
  else if (cmd === "migrate") await migrate();
  else if (cmd === "tag") await tag();
  else if (cmd === "sync-ontology") await syncOntology();
  else if (cmd === "validate") await validate();
  else if (cmd === "learn") await learn();
  else if (cmd === "list") await list();
  else if (cmd === "mark") await mark();
  else if (cmd === "log") await logManual();
  else if (cmd === "classify") await classify();
  else if (cmd === "prioritize") await prioritize();
  else if (cmd === "set") await setFields();
  else if (cmd === "db-init") await dbInit();
  else if (cmd === "db-import") await dbImport();
  else if (cmd === "export") await exportLedger();
  else if (cmd === "history") await history();
  else throw new Error("commands: import | list | mark | log | set | check | check-seo | learn | tag | migrate | validate | sync-ontology | classify | prioritize | history | export | db-init | db-import");
}
export { ALL_TACTICS };
