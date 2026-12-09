#!/usr/bin/env node
// Live check of the pages AI answers cite: does the page name us, which products it lists, what kind
// of page it is (a list an editor could add us to, one product's page, a help article…), and which
// of its sentences the answers lift. Outreach is only suggested for a checked list (decisions/rules/aeo).
//
// analyze.mjs runs it as step 6. To (re)check an existing analysis without re-reading the answers:
//   npx tsx tools/aeo-proof/live-check.mjs --run <analysis dir> --answers <answers.jsonl.gz> [--site <id>] [--format answers|tracker] [--run-id <run>] [--all] [--env …]
// By default only pages with no page kind yet are fetched (1 Firecrawl credit + 1 fast-model call each;
// a refused page is retried through the stealth proxy; Reddit threads go through Firecrawl's reddit provider).
// Every list page without a fit answer then gets one (fast model, batched).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { MODELS, arg, askJson, firecrawlCredits, flag, normUrl, pool, redditThread, scrapeMarkdown } from "./lib.mjs";
import { TASKS, classifyAll } from "./classify.mjs";
import { canonPage, loadCanonical } from "../../ontology/canonical";
import { profileOf } from "./site-profile.mjs";


/**
 * The pages worth fetching: every page an outreach or community rule could act on, and our App
 * Store listing. Whether a page already names us is read from the page, not from the answers that
 * cite it (answers name us from other sources), so the share of naming answers does not filter here.
 */
export function liveTargetsOf(pages, answersCount) {
  const minCites = Math.max(3, Math.round(answersCount / 100));
  const sorted = [...pages].sort((a, b) => b.citations - a.citations);
  return [
    ...sorted.filter((p) => p.type === "third_party" && p.citations >= minCites).slice(0, 40),
    ...sorted.filter((p) => p.type === "community" && p.citations >= 2).slice(0, 10),
    ...sorted.filter((p) => p.type === "own_listing").slice(0, 2),
  ];
}

const isReddit = (url) => /(^|\.)reddit\.com\//.test(url.replace(/^https?:\/\//, ""));
/**
 * Fetch and read each page. citingTexts(url) = the lowercased answers that cite it (for lifted lines).
 * profile = the site's (site-profile.mjs): what names us, and how to read a page in its market.
 */
export async function checkPages(targets, citingTexts, profile) {
  const NAMES_US = profile.namedOnPage;
  return pool(targets, 4, async (p) => {
    // A Reddit thread: can we still reply (archived, locked), and does anyone there name us?
    if (isReddit(p.url)) {
      const t = await redditThread(p.url);
      return t.error
        ? { url: p.url, fetched: false, page_kind: null, checkedAt: new Date().toISOString().slice(0, 10) }
        : { url: p.url, fetched: true, page_kind: "thread", mentionsOwn: NAMES_US.test(t.text), archived: t.archived, locked: t.locked, created_at: t.createdAt, comments: t.comments, title: t.title, lifted: [], checkedAt: new Date().toISOString().slice(0, 10) };
    }
    let page = await scrapeMarkdown(p.url);
    // Some sites refuse the basic fetch; try once through Firecrawl's stealth proxy.
    if ((page.markdown ?? "").length <= 200) page = await scrapeMarkdown(p.url, { proxy: "stealth" });
    const md = page.markdown ?? "";
    const mentionsOwn = NAMES_US.test(md);
    let info = {};
    if (md.length > 200) info = await askJson({ model: MODELS.fast, system: profile.pageSystem, user: md.slice(0, 20000), maxTokens: 1500 }).catch(() => ({}));
    // Lines the answers lift: a page sentence whose 7-word run appears in an answer citing it.
    const citing = citingTexts(p.url);
    const lifted = [];
    for (const s of md.split(/(?<=[.!?])\s+|\n/).map((x) => x.trim()).filter((x) => x.split(/\s+/).length >= 8)) {
      const w = s.toLowerCase().replace(/[^a-z0-9$% ]/g, " ").split(/\s+/).filter(Boolean);
      for (let k = 0; k + 7 <= w.length; k++) {
        const run = w.slice(k, k + 7).join(" ");
        if (citing.some((t) => t.replace(/[^a-z0-9$% ]/g, " ").replace(/\s+/g, " ").includes(run))) {
          lifted.push(s.slice(0, 220));
          break;
        }
      }
      if (lifted.length >= 3) break;
    }
    return { url: p.url, fetched: md.length > 200, mentionsOwn, ...info, lifted, checkedAt: new Date().toISOString().slice(0, 10) };
  });
}

/**
 * Could we be one more row on each list? Read from the products the page lists. Adds own_fits: yes | no.
 */
export async function addListFit(checks, canonical, site) {
  const todo = checks.filter((l) => l.page_kind === "list" && (l.products_in_order ?? []).length && !l.own_fits);
  if (!todo.length) return 0;
  const answers = await classifyAll(TASKS.listFit(canonical, site), todo.map((l) => ({ url: l.url, products: l.products_in_order.slice(0, 12), about: l.why_it_gets_cited ?? "" })));
  todo.forEach((l, i) => {
    if (answers[i]?.choice) (l.own_fits = answers[i].choice), (l.own_fits_confidence = answers[i].confidence);
  });
  return todo.length;
}

if (process.argv[1]?.endsWith("live-check.mjs")) {
  const dir = arg("run");
  const C = loadCanonical(arg("site", "example-site"));
  const format = arg("format", "answers");
  const runId = arg("run-id");
  const raw = gunzipSync(readFileSync(arg("answers"))).toString("utf8").trim().split("\n").map((l) => JSON.parse(l));
  const answers = raw
    .filter((a) => (format === "tracker" ? !runId || a.runId === runId : a.ok))
    .map((a) => ({
      text: format === "tracker" ? a.answer?.text ?? "" : a.text,
      cited: [...new Set((format === "tracker" ? (a.citedUrls ?? []) : [...a.sources, ...a.citationPills].map((s) => s.url)).filter(Boolean).map((u) => canonPage(C, normUrl(u))))],
    }));
  const pages = JSON.parse(readFileSync(join(dir, "pages.json"), "utf8"));
  const prev = existsSync(join(dir, "live-checks.json")) ? JSON.parse(readFileSync(join(dir, "live-checks.json"), "utf8")) : [];
  const prevBy = new Map(prev.map((l) => [l.url, l]));
  const targets = liveTargetsOf(pages, answers.length).filter((p) => flag("all") || !prevBy.get(p.url)?.page_kind);
  const checked = await checkPages(targets, (url) => answers.filter((a) => a.cited.includes(url)).map((a) => a.text.toLowerCase()), profileOf(arg("site", "example-site"), C));
  for (const l of checked) prevBy.set(l.url, l);
  const all = [...prevBy.values()];
  const fitted = await addListFit(all, C, arg("site", "example-site"));
  writeFileSync(join(dir, "live-checks.json"), JSON.stringify(all, null, 2) + "\n");
  const kinds = checked.reduce((m, l) => ((m[l.page_kind ?? "unread"] = (m[l.page_kind ?? "unread"] ?? 0) + 1), m), {});
  console.log(JSON.stringify({ run: dir, answers: answers.length, checked: checked.length, pageKinds: kinds, listsFitChecked: fitted, firecrawlCredits: firecrawlCredits.used }, null, 2));
}
