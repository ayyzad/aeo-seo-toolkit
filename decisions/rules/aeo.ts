/**
 * AEO decisions: what AI answers show (who they name, which pages they cite, what they get wrong
 * about us) turned into work, in the ledger's vocabulary (kind + tactic).
 *
 * Input: the AEO seed (sites/<site>/aeo-runs/latest.json, written by tools/aeo-proof/analyze.mjs,
 * on canonical ids). Rules:
 * - a third-party list cited often while rarely naming us → pitch it (outreach); only a page the
 *   live check read as a list of several products, on a site that is not a rival's own
 * - a forum thread or video cited often without us → a disclosed reply or a creator pitch (community)
 * - our own page cited while a rival is picked first → make the case at the top (page edit)
 * - a misconception engines repeat → fix the page that still says it, else state the fact plainly
 * - an engine that never cites us, a cited page missing from the sitemap → technical
 * - an intent where we are never named and none of our pages is cited → a new page, in the format
 *   that wins for its owner (alternatives pages, by the format table)
 * Thresholds scale with the run size, so a 40-prompt core run and a 326-prompt full run compare.
 * Every decision carries a subject (canonical.subjectOf) and its kind comes from its tactic; two
 * decisions on the same subject with the same tactic are merged (mergeSameWork).
 */
import { createHash } from 'node:crypto';
import { canonBrand, currentTactic, kindOf, matchMisconceptions, normUrl, subjectOf, type Canonical } from '../../ontology/canonical.js';
import { opportunityOntId } from '../../ontology/ids.js';
import type { Decision } from '../../ontology/types.js';

export interface AeoSeed {
  schemaVersion: number;
  site: string;
  runAt: string;
  source: string;
  answers: number;
  engines: Record<string, { answers: number; ownNamedPct: number; ownCitedPct: number }>;
  prompts: Array<{ promptId: string | null; text: string; answers: number; ownNamed: number; ownRecommended: number; ownCited: number; topPicks: Record<string, number> }>;
  pages: Array<{
    url: string;
    type: string;
    citations: number;
    ownNamed: number;
    ownRecommended: number;
    rivalFirst: number;
    prompts: string[];
    /** From the live check: does it name us, which products it lists, and what kind of page it is. */
    live: {
      mentionsOwn: boolean;
      productsInOrder: string[];
      pageKind?: 'list' | 'single_product' | 'help' | 'news' | 'thread' | 'other' | null;
      aboutProduct?: string | null;
      /** Could we be one more row on this list (a model's reading of what it lists)? */
      ownFits?: 'yes' | 'no' | null;
      /** Reddit threads: an archived or locked thread takes no replies. */
      archived?: boolean | null;
      locked?: boolean | null;
      createdAt?: string | null;
    } | null;
  }>;
  misconceptions: Array<{ id: string; answers: number; engines: string[]; claims: string[]; ownPagesStatingIt: string[] }>;
  formats: Record<string, { citations: number; ownerRecommendedPct: number }>;
  technical: { robotsBlocksAiBots: string[]; ownPagesCitedNeverInSitemap: string[] };
  /** Our own pages (sitemap), to tell whether a page for a rival already exists. */
  ownPages?: string[];
  /** Ideas from the analysis writer. The ontology validates them; it is still the only source of decisions. */
  proposals?: Array<{ kind: string; tactic: string | null; title: string; target: string | null; why: string; details: string[]; impact: string; promptIds: string[]; misconceptions?: string[] }>;
}

const pct = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 : 0);
const short = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 10);

export interface AeoRuleOptions {
  /**
   * Names the site's own pages never print (SiteConfig.neverName). A site with such a list never
   * builds a page whose point is a rival, and a question that
   * names rivals is answered by its intent group's category page instead. The rival pages are held,
   * not dropped (off by default, reviewed case by case): a "<us> vs
   * <rival>" page per rival, and any page or table the writer proposes with a rival in its title,
   * stay in the decisions with the reason and never become suggestions. Outreach to other sites'
   * lists is not our copy and is unaffected.
   */
  neverName?: string[];
}

const NEVER_NAME_HOLD =
  'Held: this site never names rivals on its own pages (SiteConfig.neverName). Off by default; review and release case by case.';

export function synthesizeAeoDecisions(seed: AeoSeed, canonical: Canonical, ownName: string, opts: AeoRuleOptions = {}): Decision[] {
  const out: Decision[] = [];
  const noRivalPages = (opts.neverName?.length ?? 0) > 0;
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const neverRe = noRivalPages ? new RegExp(`\\b(?:${opts.neverName!.map(esc).join('|')})\\b`, 'i') : null;
  const rivalNames = canonical.brands.filter((b) => b.role === 'competitor').flatMap((b) => [b.name, ...b.aliases.filter((a) => /[A-Z]/.test(a))]);
  const rivalRe = rivalNames.length ? new RegExp(`\\b(?:${rivalNames.map(esc).join('|')})\\b`) : null;
  const namesRival = (text: string) => !!(neverRe?.test(text) || rivalRe?.test(text));
  const win = seed.runAt.slice(0, 10);
  const minCites = Math.max(3, Math.round(seed.answers / 100));
  // The kind follows from the tactic (one kind per tactic), so a rule cannot file work twice.
  const add = (d: Omit<Decision, 'id' | 'sources' | 'themes' | 'type' | 'kind'> & { key: string; tactic: string; themes?: string[] }) => {
    const kind = kindOf(d.tactic);
    if (!kind) throw new Error(`synthesize-aeo: unknown tactic "${d.tactic}"`);
    const target = d.target ? normUrl(d.target) : null;
    out.push({
      id: opportunityOntId('aeo-gap', `aeo.${kind}.${short(d.key)}`, win),
      type: 'aeo-gap',
      sources: ['aeo'],
      themes: d.themes ?? [],
      subjectId: d.subjectId,
      title: d.title,
      score: Math.round(Math.min(1, d.score) * 1000) / 1000,
      action: d.action,
      reasons: d.reasons,
      evidence: d.evidence,
      kind,
      tactic: d.tactic,
      target,
      promptIds: d.promptIds ?? [],
      ...(d.intent ? { intent: d.intent } : {}),
      subject: subjectOf(canonical, { tactic: d.tactic, target, title: d.title, subjectId: d.subjectId, promptIds: d.promptIds, intent: d.intent, misconceptions: d.subjectId.startsWith('misconception:') ? [d.subjectId.slice(14)] : null }),
      ...(d.held ? { held: d.held } : {}),
    });
  };
  const maxCites = Math.max(1, ...seed.pages.map((p) => p.citations));

  // Lists and editorial pages that engines lean on without us. A pitch needs a list we can join:
  // the live check must show a page that lists several products, on a site that is not a rival's own.
  // A page nobody has checked is not pitched blind (the analysis checks every candidate).
  const isJoinableList = (p: AeoSeed['pages'][number]) => !pitchBlocker(p, canonical);
  const canReply = (p: AeoSeed['pages'][number]) => !replyBlocker(p);
  for (const p of seed.pages) {
    // Whether the page names us comes from reading it: answers citing it often name us from other
    // sources (6 of 14 did, the page did not). The share of naming answers only ranks.
    const share = p.ownNamed / p.citations;
    if (p.live?.mentionsOwn) continue;
    if (p.type === 'third_party' && p.citations >= minCites && isJoinableList(p))
      add({
        key: p.url,
        tactic: 'list-row-pitch',
        subjectId: `url:${p.url}`,
        target: p.url,
        title: `Get ${ownName} onto ${new URL(p.url).hostname.replace(/^www\./, '')}`,
        score: 0.4 + 0.6 * (p.citations / maxCites) * (1 - share),
        action: 'Pitch a row or entry with our verified facts, in the page’s own format.',
        reasons: [`Cited in ${p.citations} answers; ${p.ownNamed} of them name us (${pct(p.ownNamed, p.citations)}%)`, `Live check: a list of ${p.live!.productsInOrder.length} products without us (${p.live!.productsInOrder.slice(0, 5).join(', ')})`],
        evidence: [{ source: 'aeo', summary: `${p.citations} citations, ${p.rivalFirst} with a rival picked first` }],
        promptIds: p.prompts,
      });
    // A thread or video cited twice is enough (threads are cited less than lists); a thread that is
    // archived or locked takes no reply, whatever it says.
    if (p.type === 'community' && p.citations >= 2 && canReply(p))
      add({
        key: p.url,
        tactic: /youtube|youtu\.be|tiktok/.test(p.url) ? 'creator-pitch' : 'disclosed-reply',
        subjectId: `url:${p.url}`,
        target: p.url,
        title: /youtube|youtu\.be|tiktok/.test(p.url) ? `Pitch the creator of a cited video` : `Reply, disclosed, in a cited thread`,
        score: 0.3 + 0.5 * (p.citations / maxCites) * (1 - share),
        action: /youtube|youtu\.be|tiktok/.test(p.url) ? 'Offer the creator our facts for an update or follow-up.' : 'Post a disclosed, factual reply.',
        reasons: [
          `Cited in ${p.citations} answers; ${p.ownNamed} name us`,
          p.live?.pageKind === 'thread' ? `Open for replies (started ${p.live.createdAt ?? '?'})` : /reddit\.com/.test(p.url) ? 'Thread status not checked' : 'Video',
        ],
        evidence: [{ source: 'aeo', summary: p.url }],
        promptIds: p.prompts,
      });
  }

  // Our own pages that answers read but then recommend a rival.
  for (const p of seed.pages.filter((x) => (x.type === 'own' || x.type === 'own_listing') && x.citations >= 2 && x.rivalFirst / x.citations >= 0.3))
    add({
      key: p.url,
      tactic: 'direct-answer-opener',
      subjectId: `url:${p.url}`,
      target: p.url,
      title: p.type === 'own_listing' ? `Make the case for ${ownName} at the top of our listing` : `Make the case for ${ownName} at the top of ${new URL(p.url).pathname || '/'}`,
      score: 0.35 + 0.5 * (p.rivalFirst / p.citations) * Math.min(1, p.citations / 10),
      action: 'Open with a direct answer that recommends us for the question, then the comparison.',
      reasons: [`Read in ${p.citations} answers; a rival was picked first in ${p.rivalFirst}`],
      evidence: [{ source: 'aeo', summary: `${p.ownRecommended} of ${p.citations} recommend us` }],
      promptIds: p.prompts,
    });

  // Misconceptions: fix where we still say it, otherwise state the fact where engines look.
  for (const m of seed.misconceptions.filter((x) => x.answers > 0)) {
    const def = canonical.misconceptions.find((x) => x.id === m.id);
    const sev = def?.severity === 'high' ? 1 : def?.severity === 'medium' ? 0.7 : 0.4;
    if (m.ownPagesStatingIt.length)
      for (const url of m.ownPagesStatingIt)
        add({
          key: `${m.id}|${url}`,
          tactic: 'claim-fix',
          subjectId: `misconception:${m.id}`,
          target: url,
          title: `Remove “${def?.label ?? m.id}” from ${new URL(url).pathname}`,
          score: 0.5 + 0.5 * sev,
          action: `Rewrite the passage so it states the truth (${def?.contradicts.join(', ') || 'see facts.json'}).`,
          reasons: [`${m.answers} answers repeat it on ${m.engines.join(', ')}`, `This page still says it`],
          evidence: m.claims.slice(0, 3).map((c) => ({ source: 'aeo', summary: c })),
        });
    else
      add({
        key: m.id,
        tactic: 'fact-box',
        subjectId: `misconception:${m.id}`,
        target: null,
        title: `Engines say “${def?.label ?? m.id}”: state the fact plainly where they look`,
        score: 0.3 + 0.5 * sev * Math.min(1, m.answers / 5),
        action: 'Add a short, quotable fact (and FAQ entry) on the pages engines cite for this question.',
        reasons: [`${m.answers} answers on ${m.engines.join(', ')}; none of our pages states it`],
        evidence: m.claims.slice(0, 3).map((c) => ({ source: 'aeo', summary: c })),
      });
  }

  // Technical: an engine that never cites us, AI crawlers blocked, cited pages missing from the sitemap.
  for (const [engine, e] of Object.entries(seed.engines))
    if (e.answers >= 20 && e.ownCitedPct === 0)
      add({ key: `engine-${engine}`, tactic: 'indexing', subjectId: `engine:${engine}`, title: `${engine} never cites our site`, score: 0.6, action: 'Check the index that engine draws on (Bing for Copilot) and resubmit.', reasons: [`0 of ${e.answers} answers cite us; named in ${e.ownNamedPct}%`], evidence: [{ source: 'aeo', summary: engine }] });
  if (seed.technical.robotsBlocksAiBots.length)
    add({ key: 'robots', tactic: 'crawler-access', subjectId: 'robots', title: `robots.txt blocks ${seed.technical.robotsBlocksAiBots.join(', ')}`, score: 0.9, action: 'Allow the AI crawlers.', reasons: ['Blocked crawlers cannot cite us'], evidence: [] });
  if (seed.technical.ownPagesCitedNeverInSitemap.length)
    add({ key: 'sitemap', tactic: 'sitemap', subjectId: 'sitemap', title: `Add ${seed.technical.ownPagesCitedNeverInSitemap.length} cited pages to the sitemap`, score: 0.25, action: 'List them in sitemap.xml.', reasons: seed.technical.ownPagesCitedNeverInSitemap.slice(0, 5), evidence: [] });

  // "Alternatives to X", "X vs Y", "is X better than Y": questions about a rival where we are not
  // recommended. If we have no page for that rival, an alternatives page (the format that wins
  // for its owner) is the move. One decision per rival, with every question that asks about it.
  const RIVAL_PATTERNS = [
    /(?:alternatives?\s+to|(?:products?|brands?|machines?|tools?)\s+like|instead\s+of|better\s+than|replace)\s+([A-Z][\w ]+?)(?=\s+(?:for|if|when|with|on|that|to)\b|[?,.]|$)/gi,
    /(?:is|does|how does)\s+([A-Z][\w ]+?)\s+(?:better than|compare to|vs\.?)\s+([A-Z][\w ]+?)(?=\s+(?:for|on|when)\b|[?,.]|$)/gi,
  ];
  const ownNameRe = new RegExp(esc(ownName), 'i');
  const byRival = new Map<string, typeof seed.prompts>();
  for (const p of seed.prompts) {
    if (p.ownRecommended > 0 || ownNameRe.test(p.text)) continue;
    const names = new Set<string>();
    for (const re of RIVAL_PATTERNS) for (const m of p.text.matchAll(re)) for (const g of m.slice(1)) if (g) names.add(g.trim());
    for (const n of names) {
      const slug = canonBrand(canonical, n);
      const brand = canonical.brands.find((b) => b.slug === slug);
      if (!brand || brand.role !== 'competitor') continue;
      byRival.set(brand.slug, [...(byRival.get(brand.slug) ?? []), p]);
    }
  }
  for (const [slug, list] of byRival) {
    const brand = canonical.brands.find((b) => b.slug === slug)!;
    const ours = (seed.ownPages ?? []).filter((u) => u.includes(slug.replace(/-/g, '')) || u.includes(slug));
    const answers = list.reduce((n, p) => n + p.answers, 0);
    // A site that never names rivals: the page these questions would want is "<us> vs <rival>",
    // kept as a held idea (its intent group's page below is the work).
    if (noRivalPages) {
      add({
        key: `vs-${slug}`,
        tactic: 'comparison-page',
        subjectId: `brand:${slug}`,
        target: null,
        title: `Publish a ${ownName} vs ${brand.name} page`,
        score: 0.45 + Math.min(0.35, answers / 60),
        action: `A page comparing ${ownName} with ${brand.name}, for people who ask about ${brand.name}.`,
        reasons: [`${list.length} questions ask about ${brand.name} and do not recommend us`, ...list.slice(0, 3).map((p) => p.text)],
        evidence: [{ source: 'aeo', summary: `${answers} answers; our pages about ${brand.name}: ${ours.length ? ours.join(', ') : 'none'}` }],
        promptIds: list.map((p) => p.promptId!).filter(Boolean),
        held: NEVER_NAME_HOLD,
      });
      continue;
    }
    if (ours.some((u) => /alternative/.test(u))) continue;
    add({
      key: `alternatives-${slug}`,
      tactic: 'alternatives-page',
      subjectId: `brand:${slug}`,
      target: null,
      title: `Publish a ${brand.name} alternatives page`,
      score: 0.45 + Math.min(0.35, answers / 60),
      action: `An alternatives page for people leaving ${brand.name} (vendors' own alternatives pages get their owner recommended ${seed.formats['alternatives']?.ownerRecommendedPct ?? '?'}% of the time when cited).`,
      reasons: [`${list.length} questions ask about ${brand.name} and do not recommend us`, ...list.slice(0, 3).map((p) => p.text)],
      evidence: [{ source: 'aeo', summary: `${answers} answers; our pages about ${brand.name}: ${ours.length ? ours.join(', ') : 'none'}` }],
      promptIds: list.map((p) => p.promptId!).filter(Boolean),
    });
  }

  // New pages: an intent where we are never named and none of our pages is cited.
  const byIntent = new Map<string, typeof seed.prompts>();
  for (const p of seed.prompts) {
    if (p.ownNamed > 0 || p.ownCited > 0 || !p.promptId) continue;
    // Questions about a rival are handled by the alternatives rule above (unless the site makes no rival pages).
    if (!noRivalPages && RIVAL_PATTERNS.some((re) => new RegExp(re.source, 'i').test(p.text))) continue;
    // Only prompts with an intent group: archived prompts (kept for history) have none.
    const intent = canonical.promptById.get(p.promptId)?.intent;
    if (!intent) continue;
    byIntent.set(intent, [...(byIntent.get(intent) ?? []), p]);
  }
  const altWins = seed.formats['alternatives']?.ownerRecommendedPct ?? 0;
  for (const [intent, list] of byIntent) {
    if (list.length < 2) continue;
    const label = canonical.intents.find((i) => i.id === intent)?.label ?? intent;
    const value = canonical.intents.find((i) => i.id === intent)?.value ?? 'medium';
    const alternatives = false;
    // A best-of list names vendors; a site that never names rivals answers the group with a page
    // that explains the job and compares ways of doing it instead.
    const tactic = alternatives ? 'alternatives-page' : noRivalPages ? 'explainer' : 'best-of-list';
    add({
      key: `intent-${intent}`,
      tactic,
      subjectId: `intent:${intent}`,
      intent,
      target: null,
      title: `New page for “${label}”: we are never named on ${list.length} of its prompts`,
      score: (value === 'high' ? 0.55 : value === 'medium' ? 0.4 : 0.25) + Math.min(0.3, list.length / 20),
      action: alternatives
        ? `An alternatives page (vendors' own alternatives pages get their owner recommended ${altWins}% of the time).`
        : noRivalPages
          ? 'A use-case page that answers these questions with a method and a table comparing ways to do it, naming no vendor.'
          : 'A best-of list with a comparison table and a verdict per product.',
      reasons: list.slice(0, 4).map((p) => p.text),
      evidence: [{ source: 'aeo', summary: `${list.reduce((n, p) => n + p.answers, 0)} answers, 0 name us` }],
      promptIds: list.map((p) => p.promptId!).filter(Boolean),
    });
  }
  // Proposals from the writer: kept when they use the vocabulary, carry evidence, and the rules did
  // not already decide the same work (same kind and subject). A proposal filed under the wrong kind
  // is re-homed to its tactic's kind rather than dropped: the tactic is the specific part.
  for (const p of seed.proposals ?? []) {
    const tactic = currentTactic(p.kind, p.tactic);
    if (!tactic || !p.why) continue;
    const kind = kindOf(tactic)!;
    // Our own pages: none whose point, or title, is a rival on a site that never names them. Held, not dropped.
    const held = noRivalPages && (kind === 'new_page' || kind === 'page_edit') && (tactic === 'alternatives-page' || namesRival(p.title)) ? NEVER_NAME_HOLD : undefined;
    // A pitch the writer proposes passes the same test as the rule's: a checked list we can join.
    if (tactic === 'list-row-pitch') {
      const page = p.target ? seed.pages.find((x) => x.url === normUrl(p.target!)) : undefined;
      if (!page || !isJoinableList(page)) continue;
    }
    // A reply the writer proposes needs a thread that still takes replies.
    if (tactic === 'disclosed-reply' && p.target) {
      const page = seed.pages.find((x) => x.url === normUrl(p.target!));
      if (page && !canReply(page)) continue;
    }
    // An accuracy proposal is about the wrong claim its title or why names.
    const mis = kind === 'accuracy' ? (p.misconceptions?.length ? p.misconceptions : matchMisconceptions(canonical, `${p.title} ${p.why}`)) : [];
    const subject = subjectOf(canonical, { tactic, target: p.target, title: p.title, promptIds: p.promptIds, misconceptions: mis });
    if (out.some((d) => !d.held && d.kind === kind && d.subject === subject)) continue;
    add({
      key: `proposal|${kind}|${subject}|${tactic}`,
      tactic,
      subjectId: tactic === 'fact-box' && mis.length ? `misconception:${mis[0]}` : p.target ? `url:${p.target}` : `proposal:${short(p.title)}`,
      target: p.target,
      title: p.title,
      score: p.impact === 'high' ? 0.62 : p.impact === 'medium' ? 0.47 : 0.3,
      action: p.details[2] ?? p.details[0] ?? p.why,
      reasons: [p.why, ...p.details.slice(0, 2)],
      evidence: [{ source: 'aeo', summary: 'proposed by the analysis writer; checked against the vocabulary and the rules' }],
      promptIds: p.promptIds,
      ...(held ? { held } : {}),
    });
  }

  // Held ideas merge only with each other, so one never takes over live work's title or score.
  const unique = [...mergeSameWork(out.filter((d) => !d.held)), ...mergeSameWork(out.filter((d) => d.held))];

  const cap = (kind: string, n: number) => {
    const ranked = unique.filter((d) => d.kind === kind).sort((a, b) => b.score - a.score);
    const drop = new Set(ranked.slice(n).map((d) => d.id));
    return (d: Decision) => !drop.has(d.id);
  };
  return unique.filter(cap('outreach', 20)).filter(cap('community', 8));
}

/** Why a cited page cannot take a pitch for a list row, or null when it can. Rules and the ledger's retire step share it. */
export function pitchBlocker(p: AeoSeed['pages'][number], canonical: Canonical): string | null {
  if (!p.live) return 'not read yet';
  if (p.live.mentionsOwn) return 'the page already names us';
  if (p.live.pageKind !== 'list') return `not a list (${p.live.pageKind ?? 'could not be read'})`;
  if (p.live.productsInOrder.length < 3) return 'lists fewer than 3 products';
  if (p.live.ownFits === 'no') return `lists things we are not (${p.live.productsInOrder.slice(0, 3).join(', ')})`;
  const h = new URL(p.url).hostname.replace(/^www\./, '');
  const rivals = canonical.brands.filter((b) => b.role === 'competitor');
  const stems = new Set(rivals.flatMap((b) => [b.slug.replace(/-/g, ''), ...(b.domains ?? []).map((d) => d.split('.')[0])]));
  if (rivals.some((b) => (b.domains ?? []).some((d) => h === d || h.endsWith(`.${d}`))) || stems.has(h.split('.')[0])) return "a rival's own site";
  return null;
}
/** Why a cited thread cannot take a reply, or null when it can (or its status is unknown). */
export function replyBlocker(p: AeoSeed['pages'][number]): string | null {
  if (p.live?.archived) return `the thread is archived (started ${p.live.createdAt ?? '?'})`;
  if (p.live?.locked) return 'the thread is locked';
  if (p.live?.mentionsOwn) return 'the thread already names us';
  return null;
}

/**
 * One decision per piece of work: decisions (from two rules, a rule and a proposal, or SEO and AEO)
 * that land on the same subject with the same tactic are merged, keeping the higher score and
 * every reason. Decisions without a subject are left as they are.
 */
export function mergeSameWork(decisions: Decision[]): Decision[] {
  const merged = new Map<string, Decision>();
  const out: Decision[] = [];
  for (const d of decisions) {
    if (!d.subject || !d.tactic) {
      out.push(d);
      continue;
    }
    const k = `${d.subject}|${d.tactic}`;
    const m = merged.get(k);
    if (!m) {
      merged.set(k, d);
      out.push(d);
      continue;
    }
    if (d.score > m.score) Object.assign(m, { score: d.score, title: d.title, action: d.action, ...(d.ledger ? { ledger: d.ledger } : {}) });
    m.reasons = [...new Set([...m.reasons, ...d.reasons])];
    m.evidence = [...m.evidence, ...d.evidence];
    m.sources = [...new Set([...m.sources, ...d.sources])];
    m.promptIds = [...new Set([...(m.promptIds ?? []), ...(d.promptIds ?? [])])];
  }
  return out;
}

/**
 * Keyword gaps meet the AEO decisions: a keyword whose intent group already has a new page
 * decided becomes evidence on that decision; one whose intent our own cited page already serves
 * becomes an expansion of that page. Only what is left is a new page of its own.
 */
export function foldKeywordGaps(seo: Decision[], aeo: Decision[], seed: AeoSeed | null, canonical: Canonical): Decision[] {
  const out: Decision[] = [];
  for (const d of seo) {
    if (d.type !== 'keyword-gap' || !d.intent || d.kind !== 'new_page') {
      out.push(d);
      continue;
    }
    const host = aeo.find((a) => a.kind === 'new_page' && a.subject === `intent:${d.intent}`);
    if (host) {
      host.reasons.push(...d.reasons.filter((r) => r.startsWith('Search demand')));
      host.evidence.push(...d.evidence);
      host.sources = [...new Set([...host.sources, ...d.sources])];
      continue;
    }
    const own = (seed?.pages ?? [])
      .filter((p) => p.type === 'own' && p.prompts.some((id) => canonical.promptById.get(id)?.intent === d.intent))
      .sort((a, b) => b.citations - a.citations)[0];
    if (own) {
      const path = new URL(own.url).pathname || '/';
      Object.assign(d, {
        kind: 'page_edit',
        tactic: 'section-expansion',
        target: own.url,
        subject: `page:${own.url}`,
        title: d.title.replace(/^New page for/, `Cover on ${path}:`),
        action: 'Add a section that answers these searches on the page AI answers already cite for this intent.',
      });
      d.reasons.unshift(`${path} is already cited in ${own.citations} AI answers for this intent: expand it rather than start a page`);
    }
    out.push(d);
  }
  return out;
}
