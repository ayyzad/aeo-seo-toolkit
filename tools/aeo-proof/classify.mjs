// Closed-list judgments the AEO/SEO pipeline makes, behind one interface: every question is
// a multiple choice with described options, answered by a fast Claude model in batches, and
// each answer carries a confidence. The model knows only what the question says plus a short
// description of the site (SiteConfig.about).
//
// Key (.env): ANTHROPIC_API_KEY.

import { MODELS, askJson, pool } from "./lib.mjs";
import { getSite } from "../../shared/sites/registry.ts";

/** What the model is told the company is: the site's own description. */
export const companyOf = (site) => {
  const s = getSite(site);
  return `${s.displayName} (${s.domain}): ${s.about}`;
};

// The wording of the options, built from the site: nothing here is specific to one category.
const market = (site) => {
  const name = getSite(site).displayName;
  return {
    aboutUs: `The search is about something \`company\` does or could fairly answer, but none of the other groups fits it.`,
    offTopic: `The search is not about anything \`company\` does: a different product category, a rival's own login or how-to, jobs, or a place.`,
    listYes: `The page lists products or services of a kind \`company\` is. One more row for ${name} would fit.`,
    listNo: `The page lists things \`company\` is not (a different kind of product, retailers, or general business software). A row for ${name} would not fit.`,
    rival: `\`name\` sells the same kind of product or service as \`company\`: a buyer could choose it instead.`,
    otherBrand: `\`name\` is a real company or product, but not one a buyer would choose instead of \`company\`: a retailer or marketplace, a publisher or review site, a community, or a tool in another market.`,
  };
};

export const usage = { claude: { calls: 0 } };

// ---- Tasks: a question, its options, and the state for one item ------------------------------
export const TASKS = {
  /** A search keyword → the intent group a searcher belongs to, "ours but no group", or off-topic. */
  keywordIntent: (canonical, site) => ({
    instructions: "Which group does the person typing `search` belong to, so that a page written for that group would serve them? Pick the group that fits best.",
    criteria: {
      ...Object.fromEntries(canonical.intents.map((i) => [i.id, i.description ? `${i.label}. ${i.description}` : i.label])),
      about_us_no_group: market(site).aboutUs,
      off_topic: market(site).offTopic,
    },
    state: (item) => ({ company: companyOf(site), search: item.keyword }),
  }),
  /** A cited list page → could we be one more row on it? */
  listFit: (_canonical, site) => ({
    instructions: "Could `company` fairly be added as one more entry on the list in `page`?",
    criteria: {
      yes: market(site).listYes,
      no: market(site).listNo,
    },
    state: (item) => ({ company: companyOf(site), page: { url: item.url, apps_listed: item.products, what_it_is: item.about } }),
  }),
  /** A brand name the answers use that the registry lacks → competitor, other company, or not a brand (brand-index.mjs). */
  brandKind: (_canonical, site) => ({
    instructions: "What is `name`, as the answer quoted in `seen_in` uses it, compared with `company`?",
    criteria: {
      competitor: market(site).rival,
      other: market(site).otherBrand,
      not_a_brand: "`name` is not a company or product name: a generic term, a category, a feature, a person, or a list of several things.",
    },
    state: (item) => ({ company: companyOf(site), name: item.name, seen_in: item.context }),
  }),
  /** An accuracy action → which named wrong claim it corrects. */
  actionMisconception: (canonical, site) => ({
    instructions: "Which wrong claim about `company` is `action` meant to correct, by stating the truth or removing the wrong line?",
    criteria: {
      ...Object.fromEntries(canonical.misconceptions.map((m) => [m.id, `Engines say: ${m.label}`])),
      none: "None of these: the action is about some other fact, or is not correcting a wrong claim.",
    },
    state: (item) => ({ company: companyOf(site), action: { title: item.title, why: item.why ?? "" } }),
  }),
};

async function haikuBatch(task, items) {
  const system = `You answer one multiple-choice question about each item. The question: ${task.instructions}
The options (key: what it means):
${Object.entries(task.criteria).map(([k, v]) => `${k}: ${v}`).join("\n")}

Each item is a JSON object; \`company\` in the question refers to the item's company field. Return a JSON array only: [{"i":n,"choice":"<option key>","confidence":0.0-1.0}], one entry per item, where confidence is how sure you are.`;
  const r = await askJson({ model: MODELS.fast, system, user: JSON.stringify(items.map((it, i) => ({ i, ...task.state(it) }))), maxTokens: 4000 }).catch(() => []);
  usage.claude.calls++;
  const rows = Array.isArray(r) ? r : (r.results ?? r.items ?? []);
  return items.map((_, i) => {
    const x = rows.find((y) => y.i === i);
    return x && x.choice in task.criteria ? { choice: x.choice, confidence: Number(x.confidence ?? 0) } : { choice: null, confidence: 0 };
  });
}

/** Run the classifier over every item. Returns one { choice, confidence } per item, in order. */
export async function classifyAll(task, items, { batch = 20 } = {}) {
  const chunks = [];
  for (let i = 0; i < items.length; i += batch) chunks.push(items.slice(i, i + batch));
  const out = (await pool(chunks, 4, (c) => haikuBatch(task, c))).flat();
  return out.map((a) => ({ ...a, p: a.confidence }));
}

// ---- What the pipeline uses ---------------------------------------------------------------------
/** An answer worth acting on without a person: the model's confidence is at least 0.6. */
export const SURE = 0.6;
export const isSure = (a) => !!a?.choice && (a.p ?? a.confidence ?? 0) >= SURE;

/** Keyword → { fit: group | ours-no-group | off-topic, intent, p, needsReview }. */
export async function placeKeywords(keywords, canonical, site) {
  const answers = await classifyAll(TASKS.keywordIntent(canonical, site), keywords.map((k) => ({ keyword: k })));
  return answers.map((a) => {
    if (!a?.choice) return { fit: null, intent: null, p: 0, needsReview: true, error: a?.error };
    const fit = a.choice === "off_topic" ? "off-topic" : a.choice === "about_us_no_group" ? "ours-no-group" : "group";
    return { fit, intent: fit === "group" ? a.choice : null, p: a.p, needsReview: !isSure(a) };
  });
}

/** Accuracy work → the named misconception it corrects, when the model is sure. */
export async function tagMisconceptions(items, canonical, site) {
  const answers = await classifyAll(TASKS.actionMisconception(canonical, site), items);
  return answers.map((a) => (isSure(a) && a.choice !== "none" ? [a.choice] : []));
}
