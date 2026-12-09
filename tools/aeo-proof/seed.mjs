// The ontology's AEO seed, built from an analysis folder (analyze.mjs output). One builder, so the
// analysis and any replay of an old run produce the same shape.
//
//   npx tsx tools/aeo-proof/seed.mjs --run <analysis dir> --site example-site [--write]   # --write = sites/<site>/aeo-runs/latest.json

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENGINE, MODELS, arg, askJson, flag } from "./lib.mjs";
import { tagMisconceptions } from "./classify.mjs";
import { getSite } from "../../shared/sites/registry.ts";
import { TACTICS, canonBrand, canonPage, canonPrompt, currentTactic, isKnownTactic, kindOf, loadCanonical, matchMisconceptions, normUrl } from "../../ontology/canonical";

export async function buildSeed(dir, site) {
  const C = loadCanonical(site);
  const read = (f, fb) => (existsSync(join(dir, f)) ? JSON.parse(readFileSync(join(dir, f), "utf8")) : fb);
  const pages = read("pages.json", []);
  const prompts = read("prompts.json", []);
  const claims = read("claims.json", []);
  const live = read("live-checks.json", []);
  const technical = read("technical.json", {});
  const engines = read("engines.json", {});
  const pid = (trackerOrRunId, text) => canonPrompt(C, { source: `tracker:${trackerOrRunId}`, text }) ?? canonPrompt(C, { text });
  const promptIdOf = new Map(prompts.map((p) => [p.promptId, pid(p.promptId, p.prompt)]));
  const liveOf = new Map(live.map((l) => [canonPage(C, l.url), l]));
  const byMis = {};
  for (const c of claims) {
    if (!["wrong", "outdated", "off_message"].includes(c.verdict)) continue;
    const ms = c.misconceptions ?? matchMisconceptions(C, [c.claim, ...(c.searchPhrases ?? [])].join(" "));
    for (const m of ms) {
      const e = (byMis[m] ??= { id: m, answers: 0, engines: new Set(), claims: [], ownPagesStatingIt: new Set() });
      e.answers += c.answerIds?.length ?? 1;
      (c.engines ?? []).forEach((x) => e.engines.add(x));
      if (e.claims.length < 5) e.claims.push(c.claim);
      (c.ownSourcesStatingIt ?? []).forEach((x) => e.ownPagesStatingIt.add(canonPage(C, x.url ?? x)));
    }
  }
  // Our own pages (for "do we already have an alternatives page for X?"): the live sitemap.
  const host = `https://${getSite(site).domain}`;
  const sitemap = host ? [...(await (await fetch(`${host}/sitemap.xml`)).text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => canonPage(C, m[1])) : [];
  const byEngine = engines.byEngine ?? {};
  // Older runs' writer output has no tactic: classify it once, within the vocabulary.
  const writerActions = read("actions.json", []);
  // Labels retired since the run (one kind per tactic) are renamed, not guessed again.
  for (const a of writerActions) {
    const t = currentTactic(a.kind, a.tactic);
    if (t) (a.tactic = t), (a.kind = kindOf(t));
  }
  const untagged = writerActions.map((a, i) => ({ i, a })).filter(({ a }) => !isKnownTactic(a.kind, a.tactic));
  if (untagged.length) {
    const r = await askJson({
      model: MODELS.fast,
      system: `Pick one tactic for each action from the list for its kind: ${JSON.stringify(TACTICS)}. Return a JSON array [{"i":n,"tactic":"…"}] only.`,
      user: JSON.stringify(untagged.map(({ i, a }) => ({ i, kind: a.kind, title: a.title }))),
      maxTokens: 3000,
    }).catch(() => []);
    for (const x of Array.isArray(r) ? r : []) if (writerActions[x.i] && isKnownTactic(writerActions[x.i].kind, x.tactic)) writerActions[x.i].tactic = x.tactic;
  }
  // Which named wrong claim each accuracy idea corrects: by its words first, else the classifier when sure.
  const acc = writerActions.filter((a) => a.kind === "accuracy");
  for (const a of acc) a.misconceptions = matchMisconceptions(C, `${a.title} ${a.why ?? ""}`);
  const untaggedAcc = acc.filter((a) => !a.misconceptions.length);
  if (untaggedAcc.length) {
    const tags = await tagMisconceptions(untaggedAcc.map((a) => ({ title: a.title, why: a.why })), C, site);
    untaggedAcc.forEach((a, i) => (a.misconceptions = tags[i]));
  }
  return {
    schemaVersion: 1,
    site,
    runAt: read("answers-read.json", [])[0]?.observedAt ?? new Date().toISOString(),
    source: dir,
    answers: engines.answers ?? 0,
    engines: Object.fromEntries(Object.entries(byEngine).map(([e, v]) => [e, { answers: v.answers, ownNamedPct: v.answers ? Math.round((1000 * v.ownNamed) / v.answers) / 10 : 0, ownCitedPct: v.answers ? Math.round((1000 * v.ownCited) / v.answers) / 10 : 0 }])),
    prompts: prompts.map((p) => ({ promptId: promptIdOf.get(p.promptId) ?? null, text: p.prompt, answers: p.answers, ownNamed: p.ownNamed, ownRecommended: p.ownRecommended, ownCited: p.ownCited, topPicks: Object.fromEntries(Object.entries(p.topPicks ?? {}).map(([b, n]) => [canonBrand(C, b) ?? `unknown:${b}`, n])) })),
    pages: pages
      .filter((p) => p.citations >= 2)
      .map((p) => {
        const url = canonPage(C, p.url);
        const l = liveOf.get(url);
        return { url, type: p.type, citations: p.citations, ownNamed: p.ownNamed, ownRecommended: p.ownRecommended, rivalFirst: p.rivalFirst, prompts: (p.prompts ?? []).map((id) => promptIdOf.get(id)).filter(Boolean), live: l ? { mentionsOwn: !!l.mentionsOwn, productsInOrder: l.products_in_order ?? [], pageKind: l.page_kind ?? null, aboutProduct: l.about_product ?? null, ownFits: l.own_fits ?? null, archived: l.archived ?? null, locked: l.locked ?? null, createdAt: l.created_at ?? null } : null };
      }),
    misconceptions: Object.values(byMis).map((m) => ({ ...m, engines: [...m.engines], ownPagesStatingIt: [...m.ownPagesStatingIt] })),
    formats: read("formats.json", {}),
    ownPages: sitemap,
    // The analysis writer's ideas, as proposals: the ontology validates them and decides.
    proposals: writerActions.map((a) => ({ kind: a.kind, tactic: a.tactic ?? null, title: a.title, target: a.target ? canonPage(C, a.target) : null, why: a.why ?? "", details: a.details ?? [], impact: a.impact ?? "medium", promptIds: (a.prompts ?? []).map((t) => canonPrompt(C, { text: t })).filter(Boolean), ...(a.misconceptions?.length ? { misconceptions: a.misconceptions } : {}) })),
    technical: { robotsBlocksAiBots: technical.robotsBlocksAiBots ?? [], ownPagesCitedNeverInSitemap: (technical.ownPagesCitedNeverInSitemap ?? []).map((u) => canonPage(C, u)) },
  };
}

export function writeSeed(seed) {
  const d = join(ENGINE, "sites", seed.site, "aeo-runs");
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "latest.json"), JSON.stringify(seed, null, 2) + "\n");
}

if (process.argv[1]?.endsWith("seed.mjs")) {
  const seed = await buildSeed(arg("run"), arg("site", "example-site"));
  if (flag("write")) writeSeed(seed);
  writeFileSync(join(arg("run"), "ontology-seed.json"), JSON.stringify(seed, null, 2) + "\n");
  console.log(JSON.stringify({ answers: seed.answers, prompts: seed.prompts.length, withId: seed.prompts.filter((p) => p.promptId).length, pages: seed.pages.length, misconceptions: seed.misconceptions.map((m) => `${m.id}:${m.answers}`), ownPages: seed.ownPages.length }, null, 2));
}
void normUrl;
