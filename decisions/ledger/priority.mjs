// The urgent/important quadrant for open ledger actions: what the agent reads and how it is asked.
// ledger.mjs `prioritize` uses DEFAULT_VARIANT; priority-eval.mjs runs every variant against a
// labelled set (priority-eval.json) so a prompt change is measured, not guessed.
//
// What the agent cannot work out on its own is computed here by rule and handed to it:
//  - ownTextClaims: wrong claims (the registry's misconception phrases) found in the text WE wrote
//    or sent for the action (its brief, draft or change), with the sentence around each, so a pitch
//    that told editors "a one-year warranty" is seen as spreading the claim we are trying to remove.
//  - facts and intent value from the site's registry (ontology/maps/facts.json, intents.json).
//  - the tactic track record (`learn`'s output, from the database).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const PRIORITIES = {
  "urgent-important": "Urgent and important",
  "urgent-not-important": "Urgent, not important",
  "important-not-urgent": "Important, not urgent",
  "not-important-not-urgent": "Not important, not urgent",
};
export const VARIANTS = ["v0-baseline", "v1-inputs", "v2-rules", "v3-scores", "v4-thin-lists"];
export const DEFAULT_VARIANT = "v2-rules";

/** The text we wrote or sent for an action: its brief, the writer's draft, the change we made. */
export function ownText(a) {
  const parts = [];
  if (a.brief?.text) parts.push(a.brief.text);
  if (a.draft) parts.push([a.draft.title, a.draft.why, ...(a.draft.details ?? [])].filter(Boolean).join("\n"));
  if (a.change?.what) parts.push(typeof a.change.what === "string" ? a.change.what : JSON.stringify(a.change.what));
  return parts.join("\n\n");
}

/**
 * Wrong claims stated in our own text for an action. Accuracy actions quote the claim they fix, so
 * they are skipped. Each hit carries the sentence it was found in, for the agent (and a person) to
 * check it is a claim and not a quote.
 */
// A sentence that asks, bans or reports the claim rather than making it: a buyer's question, "never
// write 'one-year warranty'", "8 answers say there is a one-year warranty", a section heading quoted as evidence.
const QUOTED = /\?\s*$|\b(never|avoid|ban|banned|do not|don't|not)\s+(write|use|say|claim|mention|state|repeat)\b|\b(wrong|incorrect|false|claims?|answers?|cited|counters?)\b|\b(say|says) (that )?there is\b|section\b|\bban on\b|\bphrases like\b/i;

export function ownTextClaims(a, misconceptions) {
  if (a.kind === "accuracy") return [];
  const text = ownText(a);
  if (!text) return [];
  const lower = text.toLowerCase();
  const hits = [];
  for (const m of misconceptions) {
    for (const phrase of m.phrases) {
      let at = lower.indexOf(phrase);
      let found = null;
      while (at >= 0 && !found) {
        const start = Math.max(0, Math.max(text.lastIndexOf(".", at), text.lastIndexOf("\n", at)) + 1);
        const ends = [text.indexOf(".", at + phrase.length), text.indexOf("?", at + phrase.length), text.indexOf("\n", at + phrase.length)].filter((i) => i >= 0);
        const end = ends.length ? Math.min(...ends) + 1 : text.length;
        const sentence = text.slice(start, Math.min(end, start + 300)).trim();
        if (!QUOTED.test(sentence)) found = sentence;
        at = lower.indexOf(phrase, at + phrase.length);
      }
      if (found) {
        hits.push({ misconception: m.id, label: m.label, severity: m.severity, sentence: found });
        break;
      }
    }
  }
  return hits;
}

export function loadContext(siteDir, learn = null) {
  const read = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null);
  const facts = read(join(siteDir, "ontology", "maps", "facts.json")) ?? {};
  const intents = read(join(siteDir, "ontology", "maps", "intents.json"));
  return {
    facts: (facts.facts ?? []).map((f) => `${f.id}: ${f.text ?? f.statement ?? f.label}`),
    misconceptions: facts.misconceptions ?? [],
    intentValue: new Map(((intents?.intents ?? intents) ?? []).map((i) => [i.id, i.value])),
    track: (learn?.tactics ?? []).filter((t) => t.judged || t.shipped).map((t) => ({ tactic: `${t.kind}/${t.tactic}`, shipped: t.shipped, worked: t.worked, no_effect: t.no_effect, worse: t.worse })),
  };
}

function view(a, ctx, variant) {
  const base = {
    id: a.id,
    title: a.title,
    kind: a.kind,
    tactic: a.tactic,
    execution: a.execution,
    status: a.status,
    impact: a.impact,
    target: a.target,
    alsoOn: a.alsoOn?.length ?? 0,
    prompts: a.promptIds?.length ?? 0,
    misconceptions: a.misconceptions,
    why: a.why?.slice(0, 400),
    evidence: (a.evidence ?? []).slice(0, 5).map((e) => String(e).slice(0, 240)),
    createdAt: a.createdAt,
    lastEvent: a.history?.at(-1) ? `${a.history.at(-1).at.slice(0, 10)} ${a.history.at(-1).event}` : null,
    attempt: a.attempt,
  };
  if (variant === "v0-baseline") return base;
  const intent = a.intent ?? (a.subject?.startsWith("intent:") ? a.subject.slice(7) : null);
  const claims = ownTextClaims(a, ctx.misconceptions);
  return {
    ...base,
    ...(intent ? { intentValue: ctx.intentValue.get(intent) ?? null } : {}),
    ...(claims.length ? { ownTextClaims: claims } : {}),
  };
}

const QUADRANTS_TEXT = `- "urgent-important": do this week. Important AND it loses value or does harm if it waits two weeks.
- "important-not-urgent": schedule it. Moves results, but is worth as much next month.
- "urgent-not-important": quick or time-bound but small: do it only if it is cheap, or batch it.
- "not-important-not-urgent": park it.`;

const BASE_RULES = `Important = likely to change whether answer engines and searchers name, recommend and pick the brand, or how many visitors convert: the size of the evidence (prompts, citations, impressions, pages), the impact score, wrong facts about the brand on price, fees, warranty terms, shipping or eligibility (these cost trust and conversions), and the tactic's track record (a tactic that made things worse before is less important; one that worked is more).
Urgent = waiting costs something real: a wrong claim engines repeat now, a time-limited opening (a thread or list that will close or move on, an ended promo still presented as live), a pitch already sent that needs its follow-up, or work other actions depend on (for example, a fact page the pitches will link to). An action being old is not urgency. A new page or a pitch to a list is rarely urgent on its own.`;

const INPUT_NOTES = `Fields: "execution" says who does the work (code and content-edit are cheap; draft-and-rewrite means a person rewrites a whole post; manual is a person's time; agent-drafts-person-sends means a person sends it). "intentValue" is the registry's value for the topic (high, medium, low): follow it rather than your own sense of the topic. "ownTextClaims" lists wrong claims found by rule in the text WE wrote or sent for this action (a pitch brief, a draft, a change), with the sentence; check the sentence states the claim rather than quoting it. "facts" are what is true about the product.`;

const RULES = `Rules that override the general guidance:
1. Work we already sent or shipped whose own text states a wrong claim of medium or high severity (ownTextClaims, status sent or done) is urgent-important: the correction has to reach the editor or page before the claim is published and repeated. Say what to correct in the reason.
2. A cheap action (code, content-edit or dashboard-api) that fixes the same wrong claim as an urgent-important action, or that makes those fixes visible to engines (llms.txt, recrawl, IndexNow, sitemap submission), is urgent-important too: it ships with them.
3. Work built on our own first-party data (our own prices, test results, customer data) is more important than work that restates what is already on the web: engines cannot get it elsewhere.
4. A sent pitch whose text is correct only needs its follow-up on schedule: important-not-urgent unless the list is small or off-topic.`;
const THIN_LISTS = `5. A pitch, reply or guest piece on a page cited in 5 or fewer answers that does not name us yet is not important: one small page rarely moves answers, and it costs a person's time. Off-topic lists are not important at any size.`;

export function systemPrompt(site, variant, today) {
  const head = `You prioritise a marketing team's open SEO and AEO actions for ${site} (today is ${today}). The team is small: a person rewrites every blog post and sends every pitch, so time is the constraint.`;
  const strict = `Be strict: urgent-important is the short list a person could finish this week, usually no more than a fifth of the actions. Judge every action in "judge"; the actions in "context" already have a quadrant and are there so your scale matches it.`;
  if (variant === "v0-baseline")
    return `${head} Put each action in exactly one quadrant:\n${QUADRANTS_TEXT}\n${BASE_RULES}\n${strict}\nReturn JSON only: [{"id":"a-…","priority":"<quadrant>","reason":"one plain sentence naming the deciding fact"}].`;
  if (variant === "v1-inputs")
    return `${head} Put each action in exactly one quadrant:\n${QUADRANTS_TEXT}\n${BASE_RULES}\n${INPUT_NOTES}\n${strict}\nReturn JSON only: [{"id":"a-…","priority":"<quadrant>","reason":"one plain sentence naming the deciding fact"}].`;
  if (variant === "v2-rules" || variant === "v4-thin-lists")
    return `${head} Put each action in exactly one quadrant:\n${QUADRANTS_TEXT}\n${BASE_RULES}\n${INPUT_NOTES}\n${RULES}${variant === "v4-thin-lists" ? `\n${THIN_LISTS}` : ""}\n${strict} Within each quadrant, rank the actions: 1 = do first.\nReturn JSON only: [{"id":"a-…","priority":"<quadrant>","rank":n,"reason":"one plain sentence naming the deciding fact"}].`;
  // v3: score the two axes separately; the quadrant follows from the scores in code.
  return `${head} Score each action on two separate axes, 1 to 5.
importance: 5 = clearly changes whether engines and searchers name and pick the brand or how many convert; 3 = a real but modest gain; 1 = little effect.
urgency: 5 = harm or lost value within two weeks if it waits; 3 = better soon but nothing is lost by waiting a month; 1 = no time pressure.
${BASE_RULES}\n${INPUT_NOTES}\n${RULES.replaceAll("is urgent-important", "scores importance 4+ and urgency 4+").replace("is urgent-important too", "scores importance 4+ and urgency 4+ too").replace("important-not-urgent unless", "importance 3+ and urgency 3 or less unless")}
Use urgency 4 or 5 sparingly: usually no more than a fifth of the actions. Judge every action in "judge"; "context" is for scale only.
Return JSON only: [{"id":"a-…","importance":n,"urgency":n,"reason":"one plain sentence naming the deciding fact"}].`;
}

/** v3's scores → a quadrant. */
export const quadrantOf = (importance, urgency) => (importance >= 4 ? (urgency >= 4 ? "urgent-important" : "important-not-urgent") : urgency >= 4 ? "urgent-not-important" : importance >= 3 ? "important-not-urgent" : "not-important-not-urgent");

/**
 * Judge `todo` (open actions) with the given variant. `open` is every open action, for the context
 * list. Returns [{id, priority, rank?, importance?, urgency?, reason}].
 */
export async function judge({ askJson, model, site, siteDir, learnings = null, today, todo, open, variant = DEFAULT_VARIANT }) {
  const ctx = loadContext(siteDir, learnings);
  const system = systemPrompt(site, variant, today);
  const context = open.filter((a) => !todo.includes(a) && a.priority).map((a) => ({ id: a.id, title: a.title, priority: a.priority }));
  const out = [];
  for (let i = 0; i < todo.length; i += 60) {
    const batch = todo.slice(i, i + 60);
    const user = { ...(variant === "v0-baseline" ? {} : { facts: ctx.facts, misconceptions: ctx.misconceptions.map((m) => `${m.id}: ${m.label}`) }), tacticTrackRecord: ctx.track, context, judge: batch.map((a) => view(a, ctx, variant)) };
    const r = await askJson({ model, system, user: JSON.stringify(user), maxTokens: 10000 });
    for (const x of Array.isArray(r) ? r : []) {
      if (variant === "v3-scores" && Number.isFinite(x.importance) && Number.isFinite(x.urgency)) x.priority = quadrantOf(x.importance, x.urgency);
      if (PRIORITIES[x.priority]) out.push(x);
    }
  }
  return out;
}
