#!/usr/bin/env node
// Turn a set of AI answers into an AEO action list, plus an accuracy report.
//
// Run with tsx (it imports the ontology's canonical names):
//   npx tsx tools/aeo-proof/analyze.mjs --site <id> --answers <answers.jsonl.gz> [--format answers|tracker] [--run-id <run>] --out <dir> [--env …]
//
// Input is gzipped JSON lines, one AI answer per line, in one of two shapes:
//   answers (default)  { promptId, prompt, engine, observedAt, ok, text, sources: [{url}], citationPills: [{url}] }
//   tracker            a prompt-tracking export (for example the JSON form of an exported prompt-tracking CSV):
//                      { id, runId?, promptId, promptText, platform, observedAt, answer: { text }, citedUrls: [url] }
//
// Steps: read each answer (who is named, who is picked first, every claim about the brand) →
// count citations per page → check each claim against the live site and the internal facts →
// fetch the most cited pages to confirm the brand is missing and see why they win → write actions
// for outreach, community, page edits, new pages, technical fixes and accuracy.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { ENGINE, MODELS, arg, askJson, firecrawlCredits, flag, hostOf, normUrl, pool, scrapeMarkdown, usage } from "./lib.mjs";
import { TACTICS, loadLedger } from "../../decisions/ledger/ledger.mjs";
import { buildSeed, writeSeed } from "./seed.mjs";
import { addListFit, checkPages, liveTargetsOf } from "./live-check.mjs";
import { canonBrand, canonEngine, canonPage, canonPrompt, loadCanonical, matchMisconceptions } from "../../ontology/canonical";
import { profileOf } from "./site-profile.mjs";
import { classify as classifyUrl } from "./lib.mjs";
import { indexBrands } from "./brand-index.mjs";
const format = arg("format", "answers");
const out = arg("out");
mkdirSync(out, { recursive: true });
const save = (name, data) => writeFileSync(join(out, name), typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n");
const log = (...a) => console.error(new Date().toISOString().slice(11, 19), ...a);

// ---- 1. Answers ------------------------------------------------------------------------
const raw = gunzipSync(readFileSync(arg("answers"))).toString("utf8").trim().split("\n").map((l) => JSON.parse(l));
const runId = arg("run-id");
const answers = raw
  .filter((a) => (format === "tracker" ? !runId || a.runId === runId : a.ok))
  .map((a, i) =>
    format === "tracker"
      ? { id: a.id, promptId: a.promptId, prompt: a.promptText, engine: a.platform, observedAt: a.observedAt, text: a.answer?.text ?? "", cited: [...new Set((a.citedUrls ?? []).map(normUrl))] }
      : { id: `c${i}`, promptId: a.promptId, prompt: a.prompt, engine: a.engine, observedAt: a.observedAt, text: a.text, cited: [...new Set([...a.sources, ...a.citationPills].map((s) => normUrl(s.url)).filter(Boolean))] },
  );
if (arg("limit")) answers.splice(Number(arg("limit")));
// Canonical ids: engine, prompt and page, from the ontology registry (sites/<site>/ontology/maps).
let CANON = loadCanonical(arg("site", "example-site"));
// What differs by site (URL, who counts as us, rivals, truth pages, copy rules): site-profile.mjs.
let P = profileOf(arg("site", "example-site"), CANON);
const SITE = P.url;
const classify = (u) => classifyUrl(u, P.ownHosts, P.competitorHosts, P.ownListing);
const ownSlug = CANON.brands.find((b) => b.role === "own")?.slug;
for (const a of answers) {
  a.engine = canonEngine(a.engine);
  a.canonicalPromptId = canonPrompt(CANON, { source: `tracker:${a.promptId}`, text: a.prompt });
  a.cited = [...new Set(a.cited.map((u) => canonPage(CANON, u)))];
}
const unknownPrompts = [...new Set(answers.filter((a) => !a.canonicalPromptId).map((a) => a.prompt))];
log(`answers: ${answers.length}`);

// ---- 2. Read each answer ---------------------------------------------------------------
const READ_SYSTEM = `You read one AI assistant's answer to ${P.questionKind} and return JSON only.
Brands: use common names. ${P.brandsLine}
${P.usLine}
recommended = the answer presents the brand as a good choice for this asker (not just a mention, not a warning, not "alternatives to X").
top_pick = the first brand the answer recommends, or null.
${P.key}.claims = every factual statement the answer makes about ${P.name}: ${P.claimTopics}. One atomic claim each, in plain words, with the exact quote. Empty when ${P.short} is not named.
Return: {"brands":[{"name":"","recommended":false}],"top_pick":null,"${P.key}":{"named":false,"recommended":false,"claims":[{"claim":"","quote":""}]}}`;

const reads = await pool(answers, 8, async (a) => {
  try {
    return await askJson({ model: MODELS.fast, system: READ_SYSTEM, user: `Question: ${a.prompt}\n\nAnswer (${a.engine}):\n${a.text.slice(0, 14000)}`, maxTokens: 8000 });
  } catch (e) {
    return { error: String(e.message ?? e), brands: [], top_pick: null, [P.key]: { named: false, recommended: false, claims: [] } };
  }
});
// The brand index: names the registry lacks are decided once (competitor, other, not a brand) and
// remembered, and cited sites carrying a registered brand's name join its domains, so this run's
// page labels and every later run use them (tools/aeo-proof/brand-index.mjs).
if (!flag("no-brand-index")) {
  const idx = await indexBrands({ site: arg("site", "example-site"), answers: answers.map((a, i) => ({ text: a.text, cited: a.cited, names: (reads[i]?.brands ?? []).map((b) => b.name) })) });
  log(`brand index: ${idx.competitorsAdded.length} competitors added, ${idx.domainsAdded.length} domains added, ${idx.asked} names read, ${idx.unsure.length} left for review`);
  if (idx.competitorsAdded.length || idx.domainsAdded.length || idx.aliasesAdded.length) {
    CANON = loadCanonical(arg("site", "example-site"));
    P = profileOf(arg("site", "example-site"), CANON);
  }
  save("brand-index.json", idx);
}
answers.forEach((a, i) => {
  const r = reads[i] ?? {};
  a.brands = (r.brands ?? []).map((b) => b.name);
  a.recommended = (r.brands ?? []).filter((b) => b.recommended).map((b) => b.name);
  // A read that failed is not "names nobody": it is kept as unread (a long answer that runs past
  // the token cap is not one that names nobody).
  a.readError = r.error ?? null;
  a.topPick = r.top_pick ?? null;
  a.topPickSlug = a.topPick ? canonBrand(CANON, a.topPick) ?? `unknown:${a.topPick}` : null;
  a.recommendedSlugs = a.recommended.map((b) => canonBrand(CANON, b) ?? `unknown:${b}`);
  // ownNamed / ownRecommended mean "names us" / "recommends us" on every site (the seed's field names).
  a.ownNamed = !!r[P.key]?.named || P.namedInAnswer.test(a.text);
  a.ownRecommended = !!r[P.key]?.recommended;
  a.claims = r[P.key]?.claims ?? [];
  a.ownCited = a.cited.some((u) => classify(u) === "own");
});
log(`read ${answers.length} answers; ${P.name} named in ${answers.filter((a) => a.ownNamed).length}; reads that failed: ${answers.filter((a) => a.readError).length}`);

// ---- 3. Counts per page, prompt and engine ----------------------------------------------
const byUrl = new Map();
for (const a of answers)
  for (const u of a.cited) {
    const s = byUrl.get(u) ?? { url: u, type: classify(u), host: hostOf(u), citations: 0, ownNamed: 0, ownRecommended: 0, rivalFirst: 0, prompts: new Set(), engines: new Set(), answerIds: [] };
    s.citations++;
    if (a.ownNamed) s.ownNamed++;
    if (a.ownRecommended) s.ownRecommended++;
    if (a.topPick && a.topPick !== P.name && a.topPickSlug !== ownSlug) s.rivalFirst++;
    s.prompts.add(a.promptId);
    s.engines.add(a.engine);
    s.answerIds.push(a.id);
    byUrl.set(u, s);
  }
const pages = [...byUrl.values()].map((s) => ({ ...s, prompts: [...s.prompts], engines: [...s.engines] })).sort((x, y) => y.citations - x.citations);

const byPrompt = new Map();
for (const a of answers) {
  const p = byPrompt.get(a.promptId) ?? { promptId: a.promptId, prompt: a.prompt, answers: 0, ownNamed: 0, ownRecommended: 0, ownCited: 0, topPicks: {}, cited: {} };
  p.answers++;
  if (a.ownNamed) p.ownNamed++;
  if (a.ownRecommended) p.ownRecommended++;
  if (a.ownCited) p.ownCited++;
  if (a.topPick) p.topPicks[a.topPick] = (p.topPicks[a.topPick] ?? 0) + 1;
  for (const u of a.cited) p.cited[u] = (p.cited[u] ?? 0) + 1;
  byPrompt.set(a.promptId, p);
}
const prompts = [...byPrompt.values()];

const byEngine = {};
for (const a of answers) {
  const e = (byEngine[a.engine] ??= { answers: 0, ownNamed: 0, ownRecommended: 0, ownCited: 0, topPicks: {} });
  e.answers++;
  if (a.ownNamed) e.ownNamed++;
  if (a.ownRecommended) e.ownRecommended++;
  if (a.ownCited) e.ownCited++;
  if (a.topPick) e.topPicks[a.topPick] = (e.topPicks[a.topPick] ?? 0) + 1;
}
const brandRec = {};
for (const a of answers) for (const b of new Set(a.recommended)) brandRec[b] = (brandRec[b] ?? 0) + 1;

save("pages.json", pages);
save("prompts.json", prompts);
// Per-answer reading, kept so the ledger can score result checks against this run later.
save("answers-read.json", answers.map((a) => ({ id: a.id, promptId: a.promptId, canonicalPromptId: a.canonicalPromptId, prompt: a.prompt, engine: a.engine, observedAt: a.observedAt ?? new Date().toISOString(), ownNamed: a.ownNamed, ownRecommended: a.ownRecommended, ownCited: a.ownCited, topPick: a.topPickSlug, recommended: a.recommendedSlugs, ...(a.readError ? { readError: a.readError } : {}) })));
save("engines.json", { byEngine, brandRecommended: brandRec, answers: answers.length });

// ---- 4. What is true: live site markdown + internal facts --------------------------------
const corpusPaths = P.corpusPaths;
const corpusParts = await Promise.all(
  corpusPaths.map(async (p) => {
    const r = await fetch(`${SITE}/${p}`);
    return r.ok ? `### ${SITE}/${p}\n${(await r.text()).slice(0, 16000)}` : "";
  }),
);
const homeMd = await (await fetch(SITE + "/", { headers: { Accept: "text/markdown" } })).text();
// Internal facts: the site's facts file, else the registry's facts (F#) when it has any.
const facts = P.factsFile
  ? readFileSync(join(ENGINE, P.factsFile), "utf8")
  : CANON.facts?.length
    ? `# Internal facts (${P.name})\n\n${CANON.facts.map((f) => `- ${f.id}: ${f.text}`).join("\n")}`
    : "";
const TRUTH = `# What ${P.name} says on its live site (fetched ${new Date().toISOString().slice(0, 10)})\n\n### ${SITE}/ (home)\n${homeMd.slice(0, 12000)}\n\n${corpusParts.filter(Boolean).join("\n\n")}\n\n${facts}`;
save("truth-corpus.md", TRUTH);

// ---- 5. Check every claim about the brand ---------------------------------------------------
const claimMap = new Map();
for (const a of answers)
  for (const c of a.claims) {
    const key = c.claim.toLowerCase().replace(/[^a-z0-9$% ]/g, "").replace(/\s+/g, " ").trim();
    const e = claimMap.get(key) ?? { claim: c.claim, quotes: [], answerIds: [], engines: new Set(), cited: new Set() };
    e.quotes.push(c.quote);
    e.answerIds.push(a.id);
    e.engines.add(a.engine);
    a.cited.forEach((u) => e.cited.add(u));
    claimMap.set(key, e);
  }
const claims = [...claimMap.values()];
const VERIFY_SYSTEM = `You check claims AI assistants make about ${P.name} against the truth above (the live site, then the internal facts, which win when they are more specific or newer).
For each claim return {"i":n,"verdict":"correct|wrong|outdated|unverifiable|off_message","truth":"what is actually true, one sentence","ref":"F# or the page URL","severity":"high|medium|low","search_phrases":["up to 3 short phrases a source would contain if it stated the wrong version, ${P.verify.phraseExample} (wrong/outdated only, else [])"]}.
wrong = contradicts the truth. ${P.verify.outdated} unverifiable = the truth says nothing either way. ${P.verify.offMessage}
${P.verify.severity} Return a JSON array only.`;
const batches = [];
for (let i = 0; i < claims.length; i += 30) batches.push(claims.slice(i, i + 30).map((c, k) => ({ i: i + k, claim: c.claim, quote: c.quotes[0]?.slice(0, 300) })));
const verdicts = (await pool(batches, 4, (b) => askJson({ model: MODELS.judge, cached: TRUTH, system: VERIFY_SYSTEM, user: JSON.stringify(b), maxTokens: 8000 }).catch(() => []))).flat();
for (const v of verdicts) if (claims[v.i]) Object.assign(claims[v.i], { verdict: v.verdict, truth: v.truth, ref: v.ref, severity: v.severity, searchPhrases: v.search_phrases ?? [] });
for (const c of claims) if (["wrong", "outdated", "off_message"].includes(c.verdict)) c.misconceptions = matchMisconceptions(CANON, [c.claim, ...(c.searchPhrases ?? [])].join(" "));
log(`claims: ${claims.length}; wrong/outdated: ${claims.filter((c) => ["wrong", "outdated"].includes(c.verdict)).length}`);

// Where did a wrong claim come from? Look for its phrase on our own pages the answer cited.
const ownText = new Map();
async function ownMarkdown(url) {
  if (ownText.has(url)) return ownText.get(url);
  const path = new URL(url).pathname.replace(/\/$/, "");
  const r = await fetch(path ? `${SITE}${path}.md` : SITE + "/", { headers: { Accept: "text/markdown" } });
  const t = r.ok ? await r.text() : "";
  ownText.set(url, t);
  return t;
}
const bad = claims.filter((c) => ["wrong", "outdated"].includes(c.verdict));
for (const c of bad) {
  c.cited = [...c.cited];
  c.engines = [...c.engines];
  c.ownSourcesStatingIt = [];
  c.ownPagesCited = c.cited.filter((x) => classify(x) === "own");
  const phrases = (c.searchPhrases ?? []).filter((p) => p && p.length >= 4).map((p) => p.toLowerCase());
  if (!phrases.length) continue;
  for (const u of c.ownPagesCited) {
    const t = (await ownMarkdown(u)).toLowerCase();
    const hit = phrases.find((p) => t.includes(p));
    if (!hit) continue;
    const context = t.slice(Math.max(0, t.indexOf(hit) - 400), t.indexOf(hit) + 400).replace(/\s+/g, " ");
    // A phrase match is only a lead ("free shipping" also appears where a page describes rivals):
    // a reader confirms the passage says the wrong thing about us itself.
    const v = await askJson({
      model: MODELS.fast,
      system: `Answer JSON only: {"states_it": true|false, "quote": "the sentence that does, or null"}. states_it = the passage, read as an AI assistant would, says or clearly implies the claim about ${P.name} itself (not about ${P.others}).`,
      user: `Claim (wrong): ${c.claim}\nTruth: ${c.truth}\n\nPassage from ${u}:\n…${context}…`,
      maxTokens: 300,
    }).catch(() => ({ states_it: false }));
    if (v.states_it) c.ownSourcesStatingIt.push({ url: u, phrase: hit, context: (v.quote ?? context).slice(0, 300) });
  }
}
save("claims.json", claims.map((c) => ({ ...c, engines: [...c.engines], cited: [...c.cited] })));

// ---- 6. Live check of the pages that matter -------------------------------------------
// Every page an outreach or community rule could act on (tools/aeo-proof/live-check.mjs).
// A page read in the last 14 days is taken from the site's page cache (aeo-runs/page-checks.json)
// instead of being fetched again. A page we pitched is always read again: its result check needs
// today's page. --fresh-pages ignores the cache.
const pageCacheFile = join(ENGINE, "sites", arg("site", "example-site"), "aeo-runs", "page-checks.json");
const pageCache = existsSync(pageCacheFile) ? JSON.parse(readFileSync(pageCacheFile, "utf8")) : {};
const pitched = new Set(loadLedger(join(ENGINE, "sites", arg("site", "example-site"))).actions.filter((x) => x.kind === "outreach" && ["sent", "verified", "done"].includes(x.status)).map((x) => x.target));
const PAGE_DAYS = 14;
const fresh = (l) => l?.page_kind && l.checkedAt && (Date.now() - Date.parse(l.checkedAt)) / 864e5 <= PAGE_DAYS;
const targets = liveTargetsOf(pages, answers.length);
const reuse = flag("fresh-pages") ? [] : targets.filter((p) => !pitched.has(p.url) && fresh(pageCache[p.url]));
const reusedUrls = new Set(reuse.map((p) => p.url));
const checked = await checkPages(targets.filter((p) => !reusedUrls.has(p.url)), (url) => answers.filter((a) => a.cited.includes(url)).map((a) => a.text.toLowerCase()), P);
const live = [...reuse.map((p) => pageCache[p.url]), ...checked];
await addListFit(live, CANON, arg("site", "example-site"));
for (const l of live) if (l.fetched || l.page_kind) pageCache[l.url] = l;
writeFileSync(pageCacheFile, JSON.stringify(pageCache, null, 1) + "\n");
save("live-checks.json", live);
log(`live-checked ${checked.length} pages, ${reuse.length} from the page cache; Firecrawl credits so far ${firecrawlCredits.used}`);

// ---- 7. Technical checks ---------------------------------------------------------------
const robots = await (await fetch(`${SITE}/robots.txt`)).text();
const AI_BOTS = ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-SearchBot", "PerplexityBot", "Google-Extended", "Bingbot", "Applebot-Extended", "CCBot"];
const blocked = AI_BOTS.filter((b) => new RegExp(`User-agent:\\s*${b}[\\s\\S]*?Disallow:\\s*/\\s*$`, "im").test(robots));
const sitemapXml = await (await fetch(`${SITE}/sitemap.xml`)).text();
const sitemap = [...sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => normUrl(m[1]));
const technical = {
  robotsBlocksAiBots: blocked,
  sitemapUrls: sitemap.length,
  llmsTxt: (await fetch(`${SITE}/llms.txt`)).status,
  homeMarkdown: homeMd.length > 500,
  ownPagesCitedNeverInSitemap: pages.filter((p) => p.type === "own" && !sitemap.includes(p.url)).map((p) => p.url),
  engines: Object.fromEntries(Object.entries(byEngine).map(([e, v]) => [e, { answers: v.answers, ownNamedPct: pct(v.ownNamed, v.answers), ownCitedPct: pct(v.ownCited, v.answers) }])),
};
save("technical.json", technical);
function pct(n, d) {
  return d ? Math.round((1000 * n) / d) / 10 : 0;
}

// ---- 7b. Which page formats win for their owner ------------------------------------------
// When an answer cites a vendor's own page, does it recommend that vendor? Grouped by page type,
// this says which formats to build (for example, whether alternatives pages convert and comparisons don't).
const VENDOR_HOSTS = P.vendorHosts;
const vendorOf = (u) => {
  const h = hostOf(u);
  const k = Object.keys(VENDOR_HOSTS).find((d) => h === d || h.endsWith(`.${d}`));
  return k ? VENDOR_HOSTS[k] : null;
};
const pageType = (u) => {
  const p = (() => { try { return new URL(u).pathname.toLowerCase(); } catch { return ""; } })();
  if (!p || p === "/") return "homepage";
  if (/alternative|apps-like|similar-to|instead-of/.test(p)) return "alternatives";
  if (/-vs-|versus|compar/.test(p)) return "comparison";
  if (/\/(hc|help|support|faq)/.test(p) || /faq/.test(p)) return "help/faq";
  if (/best-|top-\d|\/best\//.test(p)) return "best-of list";
  if (/pricing|plans|fees/.test(p)) return "pricing/fees";
  if (/blog|guide|how-to|article/.test(p)) return "guide/blog";
  return "other";
};
const formatWins = {};
for (const a of answers)
  for (const u of a.cited) {
    const v = vendorOf(u);
    if (!v) continue;
    const t = pageType(u);
    const f = (formatWins[t] ??= { citations: 0, ownerRecommended: 0, ownerFirst: 0, vendors: new Set(), examples: new Set() });
    f.citations++;
    if (a.recommended.includes(v)) f.ownerRecommended++;
    if (a.topPick === v) f.ownerFirst++;
    f.vendors.add(v);
    if (f.examples.size < 4) f.examples.add(u);
  }
const formats = Object.fromEntries(
  Object.entries(formatWins)
    .sort((a, b) => b[1].citations - a[1].citations)
    .map(([t, f]) => [t, { citations: f.citations, ownerRecommendedPct: pct(f.ownerRecommended, f.citations), ownerFirstPct: pct(f.ownerFirst, f.citations), vendors: [...f.vendors], examples: [...f.examples] }]),
);
save("formats.json", formats);

// "Alternatives to X" questions where we are not recommended, and whether we have a page for X.
const altGaps = {};
for (const p of prompts) {
  const m = p.prompt.match(/(?:alternatives?\s+to|instead\s+of|apps?\s+like|better\s+than|compare[sd]?\s+to)\s+([A-Z][\w\s]+?)(?:\s+(?:for|if|when|with|on|that)\b|[?,.]|$)/i);
  if (!m || p.ownRecommended > 0) continue;
  const subject = m[1].trim().replace(/\s+(rewards?|app)$/i, "");
  const slug = subject.toLowerCase().replace(/\s+/g, "-");
  const g = (altGaps[subject] ??= { subject, prompts: [], answers: 0, ownNamed: 0, ourPages: sitemap.filter((u) => u.includes(slug)) });
  g.prompts.push(p.prompt);
  g.answers += p.answers;
  g.ownNamed += p.ownNamed;
}
// Rivals in head-to-head questions ("Is Steamwell better than Grindhouse…") count too.
for (const p of prompts) {
  const m = p.prompt.match(/(?:is|does|how does)\s+([A-Z][\w ]+?)\s+(?:better than|compare to|vs\.?)\s+([A-Z][\w ]+?)(?:\s+for|\?|$)/i);
  if (!m || P.namedInAnswer.test(p.prompt) || p.ownRecommended > 0) continue;
  for (const s of [m[1], m[2]]) {
    const subject = s.trim().replace(/\s+(rewards?|app)$/i, "");
    const slug = subject.toLowerCase().replace(/\s+/g, "-");
    const g = (altGaps[subject] ??= { subject, prompts: [], answers: 0, ownNamed: 0, ourPages: sitemap.filter((u) => u.includes(slug)) });
    g.prompts.push(p.prompt);
    g.answers += p.answers;
    g.ownNamed += p.ownNamed;
  }
}
save("alternatives-gaps.json", altGaps);

// ---- 8. Candidates per kind --------------------------------------------------------------
const liveBy = Object.fromEntries(live.map((l) => [l.url, l]));
const promptText = Object.fromEntries(prompts.map((p) => [p.promptId, p.prompt]));
// The writer reads these field names.
const lean = (p) => ({
  url: p.url,
  citations: p.citations,
  [`${P.key}NamedIn`]: p.ownNamed,
  [`${P.key}RecommendedIn`]: p.ownRecommended,
  rivalPickedFirstIn: p.rivalFirst,
  engines: p.engines,
  prompts: p.prompts.slice(0, 4).map((id) => promptText[id]),
  live: liveBy[p.url] ? { [`mentions${P.short}`]: liveBy[p.url].mentionsOwn, productsInOrder: liveBy[p.url].products_in_order?.slice(0, 8), format: liveBy[p.url].format, whyCited: liveBy[p.url].why_it_gets_cited, lifted: liveBy[p.url].lifted } : null,
});
// Thresholds scale with the run: 3 citations in ~300 answers, more in a bigger run.
const minCites = Math.max(3, Math.round(answers.length / 100));
const candidates = {
  outreach: pages.filter((p) => p.type === "third_party" && p.citations >= minCites && p.ownNamed / p.citations < 0.4 && liveBy[p.url]?.mentionsOwn !== true).slice(0, 25).map(lean),
  community: pages.filter((p) => p.type === "community" && p.citations >= 2 && p.ownNamed / p.citations < 0.5).slice(0, 8).map(lean),
  page_edit: pages.filter((p) => (p.type === "own" || p.type === "own_listing") && p.citations >= 2 && p.rivalFirst / p.citations >= 0.3).slice(0, 12).map(lean),
  accuracy: bad
    .sort((x, y) => (x.severity === "high" ? -1 : 1) - (y.severity === "high" ? -1 : 1) || y.answerIds.length - x.answerIds.length)
    .slice(0, 25)
    .map((c) => ({ claim: c.claim, verdict: c.verdict, truth: c.truth, ref: c.ref, severity: c.severity, answers: c.answerIds.length, engines: c.engines, quote: c.quotes[0], ownPagesCitedByThoseAnswers: c.ownPagesCited, ownPagesThatStillSayIt: c.ownSourcesStatingIt, otherSourcesCited: c.cited.filter((u) => classify(u) !== "own").slice(0, 6) })),
  new_page: {
    formatsThatWinForTheirOwner: formats,
    [`rivalsAskedAboutWhere${P.short}IsNotRecommended`]: Object.values(altGaps).sort((a, b) => b.answers - a.answers),
    [`promptsWhere${P.short}IsNeverNamed`]: prompts
      .filter((p) => p.ownRecommended === 0 && p.ownCited === 0)
      .map((p) => ({ prompt: p.prompt, answers: p.answers, [`${P.key}Named`]: p.ownNamed, topPicks: p.topPicks, topCited: Object.entries(p.cited).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([u, n]) => ({ url: u, type: classify(u), pageType: pageType(u), citations: n, ...(liveBy[u]?.format ? { format: liveBy[u].format } : {}) })) })),
  },
  technical,
};
save("candidates.json", candidates);

// ---- 9. Write the actions -------------------------------------------------------------------
const WRITER_SYSTEM = `You turn measured evidence from AI-answer tracking into a ranked action list for ${P.team} marketing team, the way an AEO analyst would.
Rules:
- Use only the numbers in the evidence; never invent counts or percentages.
- ${P.copyRules}
- Each action: {"kind":"outreach|community|page_edit|new_page|technical|accuracy","title":"imperative, specific","target":"url or null","why":"one sentence with the key numbers","details":["3-5 short evidence bullets: current state, why the winners win (format, lifted lines), what to do, what to say"],"impact":"high|medium|low","prompts":["the questions it should win"]}.
- Outreach and community: one action per site (merge several pages of the same site into one action and list them). Keep every page with 8 or more citations as an action. Pages with fewer citations may be grouped into one "smaller lists" action that names each page.
- ${P.newPageRules}
- Skip a candidate when the evidence is thin (say 2 citations and no prompt) or the page is a competitor's own.
- Every action names one tactic from this list for its kind: ${JSON.stringify(TACTICS)}. Accuracy actions also give "claimPhrases": short lowercase phrases that identify the wrong claim in an answer (e.g. "no minimum").
- The ledger below says what is already tracked and what was tried. Do not propose an action already open on the same target with the same tactic (it is updated automatically). Never propose a tactic that already ended "no_effect" or "worse" on the same target; if that target still matters, use a different tactic and add "variationNote": how it differs and why it may work this time. Prefer tactics with a good measured record.
Return {"actions":[...]} only.`;
const kinds = ["outreach", "community", "page_edit", "accuracy", "new_page", "technical"];
// What the ledger already knows: open work, failures not to repeat, tactic records.
const ledgerSite = arg("site", "example-site");
const ledger = loadLedger(join(ENGINE, "sites", ledgerSite));
const learningsFile = join(ENGINE, "sites", ledgerSite, "learnings.json");
const learned = existsSync(learningsFile) ? JSON.parse(readFileSync(learningsFile, "utf8")) : null;
const ledgerBrief = JSON.stringify({
  openOrShipped: ledger.actions.filter((a) => !["dismissed", "superseded"].includes(a.status)).map((a) => ({ kind: a.kind, tactic: a.tactic, target: a.target, title: a.title.slice(0, 100), status: a.status, outcome: a.outcome })).slice(0, 150),
  doNotRepeat: learned?.doNotRepeat ?? [],
  tacticRecords: (learned?.tactics ?? []).filter((t) => t.judged).map((t) => ({ kind: t.kind, tactic: t.tactic, worked: t.worked, judged: t.judged })),
}).slice(0, 30000);
const written = await pool(kinds, 3, async (k) => {
  const extra =
    `\nLedger:\n${ledgerBrief}` +
    (k === "new_page"
      ? `\nOur sitemap (pages that already exist):\n${sitemap.map((u) => u.replace(SITE, "")).join("\n")}\nGroup the gap prompts into page ideas; do not propose a page that already exists (propose an edit to it instead, as kind page_edit).`
      : k === "technical"
        ? `\nPer-engine evidence and site checks are in the candidates. Also consider ${P.technicalHint} seen in the accuracy data: ${JSON.stringify(candidates.accuracy.slice(0, 8))}`
        : "");
  const r = await askJson({
    model: MODELS.writer,
    cached: TRUTH,
    system: WRITER_SYSTEM,
    user: `Kind: ${k}\nAnswers analysed: ${answers.length} across ${prompts.length} prompts and ${Object.keys(byEngine).length} engines.\nEvidence:\n${JSON.stringify(candidates[k]).slice(0, 60000)}${extra}`,
    maxTokens: 12000,
  }).catch((e) => ({ actions: [], error: String(e.message ?? e) }));
  return (r.actions ?? []).map((a) => ({ ...a, kind: a.kind ?? k }));
});
const actions = written.flat();
const rankImpact = { high: 0, medium: 1, low: 2 };
actions.sort((a, b) => (rankImpact[a.impact] ?? 3) - (rankImpact[b.impact] ?? 3));
actions.forEach((a, i) => (a.rank = i + 1));
save("actions.json", actions);

// ---- 9b. The writer drafts copy; it does not create actions ----------------------------------------
// Actions come from one place: the ontology (npm run intelligence → ledger sync-ontology). These
// drafts (actions.json in this folder) are attached to the ontology's decisions on the same page.

// ---- 10. Readable reports -----------------------------------------------------------------
const md = [`# AEO actions (our process)`, ``, `${answers.length} answers, ${prompts.length} prompts, engines: ${Object.keys(byEngine).join(", ")}. Input: ${arg("answers")}.`, ``];
for (const a of actions) {
  md.push(`## ${a.rank}. [${a.kind}] ${a.title} (${a.impact})`, a.target ? `Target: ${a.target}` : "", `Why: ${a.why}`, ...(a.details ?? []).map((d) => `- ${d}`), a.prompts?.length ? `Questions: ${a.prompts.join(" | ")}` : "", "");
}
save("actions.md", md.filter((l) => l !== "").join("\n").replace(/\n## /g, "\n\n## ") + "\n");

const acc = [`# Accuracy: what AI answers claim about ${P.name}`, ``, `${claims.length} distinct claims in ${answers.filter((a) => a.claims.length).length} answers that described ${P.short}.`, ``];
const counts = claims.reduce((m, c) => ((m[c.verdict ?? "unchecked"] = (m[c.verdict ?? "unchecked"] ?? 0) + 1), m), {});
acc.push(`Verdicts: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ")}.`, ``, `## Wrong or outdated`, ``);
for (const c of bad.sort((x, y) => y.answerIds.length - x.answerIds.length)) {
  acc.push(
    `- **${c.claim}** (${c.verdict}, ${c.severity}; ${c.answerIds.length} answers on ${[...c.engines].join(", ")})`,
    `  - True: ${c.truth} [${c.ref}]`,
    c.ownSourcesStatingIt?.length ? `  - Our own page still says it: ${c.ownSourcesStatingIt.map((s) => `${s.url} ("…${s.context}…")`).join("; ")}` : `  - Sources those answers cited: ${[...c.cited].slice(0, 5).join(", ")}`,
  );
}
save("accuracy.md", acc.join("\n") + "\n");

// ---- 11. The ontology's AEO seed (sites/<site>/aeo-runs/latest.json), from this folder -------------
const seed = await buildSeed(out, arg("site", "example-site"));
writeSeed(seed);
save("ontology-seed.json", seed);

const summary = { answers: answers.length, prompts: prompts.length, engines: technical.engines, pages: pages.length, claims: claims.length, claimVerdicts: counts, actions: actions.length, actionsByKind: actions.reduce((m, a) => ((m[a.kind] = (m[a.kind] ?? 0) + 1), m), {}), usage, firecrawlCredits: firecrawlCredits.used };
save("summary.json", summary);
console.log(JSON.stringify(summary, null, 2));
