/**
 * The four known flaws in the rules each with the case that exposed it:
 * 1. duplicates slipped through because work was identified by URL or title;
 * 2. one kind of work was filed under several labels;
 * 3. outreach pitched pages that are not lists (a product profile page);
 * 4. keyword gaps ranked by search volume, not fit;
 * plus the sync cap counting work already tracked, and learnings that never moved a score.
 */
import { describe, expect, it } from 'vitest';
import { TACTICS, currentTactic, kindOf, loadCanonical, subjectOf, type Canonical } from '../../ontology/canonical.js';
import { foldKeywordGaps, mergeSameWork, synthesizeAeoDecisions, type AeoSeed } from '../rules/aeo.js';
import { applyTrackRecord, checkAgainstLedger, trackRecordFactor } from '../ledger-check.js';
import { scoreIntentGap } from '../rules/seo.js';
import { planSync } from '../ledger/plan.mjs';
import type { Decision } from '../../ontology/types.js';

const base = loadCanonical('example-site');
// Tests do not depend on the reviewed keyword map: they bring their own.
const c: Canonical = {
  ...base,
  keywords: new Map([
    ['coffee grinder retail', { key: 'coffee grinder retail', keyword: 'retail coffee grinders', intent: null, reason: 'not our product', at: '2026-12-07' }],
    ['500 espresso machine under', { key: '500 espresso machine under', keyword: 'espresso machine under 500', intent: 'best-espresso-machine-by-budget', reason: 'budget machines', at: '2026-12-07' }],
  ]),
};

describe('one kind per tactic', () => {
  it('files every tactic under exactly one kind', () => {
    const all = Object.values(TACTICS).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(kindOf('claim-fix')).toBe('accuracy');
    expect(kindOf('fact-box')).toBe('accuracy');
    expect(kindOf('list-row-pitch')).toBe('outreach');
    expect(kindOf('made-up')).toBeNull();
  });
  it('re-homes retired labels', () => {
    expect(currentTactic('outreach', 'correction-request')).toBe('correction-request');
    expect(currentTactic('page_edit', 'claim-fix')).toBe('claim-fix');
    expect(currentTactic('page_edit', 'direct-answer-opener')).toBe('direct-answer-opener');
  });
});

describe('work is identified by what it is about', () => {
  it('names an alternatives page by its rival, with or without a proposed URL', () => {
    const a = subjectOf(c, { tactic: 'alternatives-page', title: 'Publish a Steamwell alternatives page' });
    const b = subjectOf(c, { tactic: 'alternatives-page', title: 'Publish a Steamwell alternatives page for small kitchens', target: 'https://brewline.example/blog/steamwell-alternatives' });
    const r = subjectOf(c, { tactic: 'alternatives-page', title: 'Publish a Grindhouse alternatives page', target: 'https://brewline.example/blog/grindhouse-alternatives' });
    expect(a).toBe('rival:steamwell');
    expect(b).toBe(a);
    expect(r).toBe('rival:grindhouse');
  });
  it('ignores the counts in a title: the same intent is the same new page', () => {
    const one = subjectOf(c, { tactic: 'best-of-list', title: 'New page for “Best espresso machine for a budget”: we are never named on 5 of its prompts', subjectId: 'intent:best-espresso-machine-by-budget' });
    const two = subjectOf(c, { tactic: 'best-of-list', title: 'New page for “Best espresso machine for a budget”: we are never named on 7 of its prompts', subjectId: 'intent:best-espresso-machine-by-budget' });
    expect(one).toBe('intent:best-espresso-machine-by-budget');
    expect(two).toBe(one);
  });
  it('treats stating one fact on several pages as one piece of work, and a claim fix as work on its page', () => {
    const warranty = subjectOf(c, { tactic: 'fact-box', target: 'https://brewline.example/warranty', misconceptions: ['one-year-warranty'] });
    const listing = subjectOf(c, { tactic: 'fact-box', target: 'https://marketplace.example/brewline-compact', misconceptions: ['one-year-warranty'] });
    expect(warranty).toBe('mis:one-year-warranty');
    expect(listing).toBe(warranty);
    expect(subjectOf(c, { tactic: 'claim-fix', target: 'https://brewline.example/warranty', misconceptions: ['one-year-warranty'] })).toBe('page:https://brewline.example/warranty');
  });
  it('places a keyword gap in its intent group, and names an unplaced one by its keyword', () => {
    expect(subjectOf(c, { tactic: 'explainer', title: 'Keyword gap: “espresso machine under 500” (steamwell.example ranks #4)' })).toBe('intent:best-espresso-machine-by-budget');
    expect(subjectOf(c, { tactic: 'explainer', title: 'Keyword gap: “how to clean a milk frother” (generic; grindhouse.example ranks #9)' })).toBe('keyword:a clean frother how milk to');
  });
});

describe('AEO rules after the fixes', () => {
  const live = (pageKind: 'list' | 'single_product' | 'help', n: number) => ({ mentionsOwn: false, productsInOrder: ['Steamwell', 'Grindhouse', 'Cuppa & Co', 'Acme Espresso', 'Roastly', 'Pourover Co'].slice(0, n), pageKind });
  const seed: AeoSeed = {
    schemaVersion: 1,
    site: 'example-site',
    runAt: '2026-12-07T00:00:00Z',
    source: 'test',
    answers: 241,
    engines: {},
    prompts: [],
    pages: [
      { url: 'https://coffeereview.example/best-home-espresso-machines', type: 'third_party', citations: 42, ownNamed: 6, ownRecommended: 2, rivalFirst: 30, prompts: [], live: live('list', 6) },
      // A single product's profile page: it lists similar products at the side, but there is no list to join.
      { url: 'https://marketplace.example/products/steamwell-pro-1', type: 'third_party', citations: 11, ownNamed: 0, ownRecommended: 0, rivalFirst: 8, prompts: [], live: live('single_product', 6) },
      // A rival's own help centre.
      { url: 'https://help.steamwell.example/articles/227046787', type: 'third_party', citations: 6, ownNamed: 0, ownRecommended: 0, rivalFirst: 6, prompts: [], live: live('list', 3) },
      // Never checked: not pitched blind.
      { url: 'https://baristablog.example/best-espresso-machine-for-small-kitchens', type: 'third_party', citations: 6, ownNamed: 2, ownRecommended: 0, rivalFirst: 4, prompts: [], live: null },
      { url: 'https://marketplace.example/brewline-compact', type: 'own_listing', citations: 13, ownNamed: 13, ownRecommended: 6, rivalFirst: 4, prompts: [], live: null },
      // A roundup: 6 of the 14 answers citing it name us (from other sources); the page itself does not.
      { url: 'https://roundup.example/blog/steamwell-alternatives', type: 'third_party', citations: 14, ownNamed: 6, ownRecommended: 2, rivalFirst: 9, prompts: [], live: { ...live('list', 6), ownFits: 'yes' } },
      // A list of commercial cafe machines: Brewline is a home machine.
      { url: 'https://cafegear.example/blog/commercial-espresso-machine-top-picks', type: 'third_party', citations: 5, ownNamed: 0, ownRecommended: 0, rivalFirst: 0, prompts: [], live: { ...live('list', 5), ownFits: 'no' } },
      // A 2022 thread is archived: no replies possible.
      { url: 'https://reddit.com/r/espresso/comments/zcfs9g/which_machine_has_no_waiting_time', type: 'community', citations: 2, ownNamed: 0, ownRecommended: 0, rivalFirst: 2, prompts: [], live: { mentionsOwn: false, productsInOrder: [], pageKind: 'thread', archived: true, locked: false, createdAt: '2022-12-04' } },
      { url: 'https://reddit.com/r/espresso/comments/18a0a7m/what_is_the_best_machine_for_a_small_kitchen', type: 'community', citations: 2, ownNamed: 0, ownRecommended: 0, rivalFirst: 2, prompts: [], live: { mentionsOwn: false, productsInOrder: [], pageKind: 'thread', archived: false, locked: false, createdAt: '2026-06-01' } },
    ],
    misconceptions: [
      { id: 'one-year-warranty', answers: 26, engines: ['gemini', 'chatgpt'], claims: ['one-year warranty'], ownPagesStatingIt: ['https://brewline.example/warranty'] },
      { id: 'capsule-machine', answers: 4, engines: ['gemini'], claims: ['uses capsules'], ownPagesStatingIt: ['https://brewline.example/warranty'] },
    ],
    formats: {},
    technical: { robotsBlocksAiBots: [], ownPagesCitedNeverInSitemap: [] },
    // The writer proposed pitching a profile page and a site that could not be fetched: same test as the rule.
    proposals: [
      { kind: 'outreach', tactic: 'list-row-pitch', title: 'Get Brewline onto the marketplace profile', target: 'https://marketplace.example/products/steamwell-pro-1', why: 'cited 11 times', details: [], impact: 'medium', promptIds: [] },
      { kind: 'outreach', tactic: 'list-row-pitch', title: 'Pitch the buyers guide', target: 'https://buyersguide.example/espresso-machine-pros-cons', why: 'cited 8 times', details: [], impact: 'medium', promptIds: [] },
    ],
  };
  const ds = synthesizeAeoDecisions(seed, c, 'Brewline');

  it('pitches only lists we can join, whoever proposes the pitch', () => {
    expect(ds.filter((d) => d.kind === 'outreach').map((d) => d.target).sort()).toEqual([
      'https://coffeereview.example/best-home-espresso-machines',
      'https://roundup.example/blog/steamwell-alternatives',
    ]);
  });
  it('replies only in threads that still take replies, from two citations', () => {
    expect(ds.filter((d) => d.kind === 'community').map((d) => d.target)).toEqual(['https://reddit.com/r/espresso/comments/18a0a7m/what_is_the_best_machine_for_a_small_kitchen']);
  });
  it('edits our marketplace listing as a page, not under its own tactic', () => {
    const store = ds.find((d) => d.target === 'https://marketplace.example/brewline-compact');
    expect(store?.kind).toBe('page_edit');
    expect(store?.tactic).toBe('direct-answer-opener');
  });
  it('merges two misconceptions on one page into one claim fix', () => {
    const fixes = ds.filter((d) => d.tactic === 'claim-fix');
    expect(fixes).toHaveLength(1);
    expect(fixes[0].subject).toBe('page:https://brewline.example/warranty');
    expect(fixes[0].reasons.join(' ')).toMatch(/26 answers/);
    expect(fixes[0].reasons.join(' ')).toMatch(/4 answers/);
  });
});

describe('keyword gaps are scored by fit and join existing work', () => {
  const kw = (intent: string): Decision => ({
    id: `opp:keyword-gap:intent:${intent}`,
    type: 'keyword-gap',
    subjectId: 'theme:machines',
    title: 'New page for “x”: rivals rank for searches we miss',
    score: 0.8,
    action: 'produce-or-hydrate',
    reasons: ['Search demand: “espresso machine under 500” (~2,400/mo; steamwell.example #4)'],
    evidence: [{ source: 'dataforseo', summary: 'steamwell.example · “espresso machine under 500” · vol 2400 · rank 4' }],
    themes: [],
    sources: ['dataforseo'],
    kind: 'new_page',
    tactic: 'explainer',
    target: null,
    intent,
  });
  it('ranks a high-value intent above a low-value one at the same demand', () => {
    expect(scoreIntentGap(5000, 5, 'high')).toBeGreaterThan(scoreIntentGap(5000, 5, 'low'));
  });
  it('adds the searches to a new page already decided for the same intent', () => {
    const aeo: Decision = { ...kw('best-espresso-machine-by-budget'), id: 'opp:aeo', type: 'aeo-gap', tactic: 'best-of-list', reasons: ['never named'], evidence: [], sources: ['aeo'], subject: 'intent:best-espresso-machine-by-budget' };
    const out = foldKeywordGaps([kw('best-espresso-machine-by-budget')], [aeo], null, c);
    expect(out).toHaveLength(0);
    expect(aeo.reasons.some((r) => r.startsWith('Search demand'))).toBe(true);
    expect(aeo.sources).toContain('dataforseo');
  });
  it('expands our page when AI answers already cite it for that intent', () => {
    const intent = 'best-espresso-machine-by-budget';
    const promptId = c.prompts.find((p) => p.intent === intent)!.id;
    const seed = { pages: [{ url: 'https://brewline.example/blog/best-espresso-machines-the-complete-2026-guide', type: 'own', citations: 9, ownNamed: 9, ownRecommended: 4, rivalFirst: 2, prompts: [promptId], live: null }] } as unknown as AeoSeed;
    const [d] = foldKeywordGaps([kw(intent)], [], seed, c);
    expect(d.kind).toBe('page_edit');
    expect(d.tactic).toBe('section-expansion');
    expect(d.target).toBe('https://brewline.example/blog/best-espresso-machines-the-complete-2026-guide');
  });
});

describe('the same work from SEO and AEO is one decision', () => {
  it('merges two decisions with the same subject and tactic, keeping every reason', () => {
    const mk = (id: string, score: number, reason: string): Decision => ({ id, type: 'keyword-gap', subjectId: 't', title: id, score, action: '', reasons: [reason], evidence: [], themes: [], sources: ['dataforseo'], kind: 'page_edit', tactic: 'section-expansion', subject: 'page:https://brewline.example/blog/steamwell-alternatives-for-small-kitchens' });
    const out = mergeSameWork([mk('alternatives to steamwell', 0.65, 'we rank #7 for “alternatives to steamwell”'), mk('alternative to steamwell', 0.49, 'we rank #9 for “alternative to steamwell”')]);
    expect(out).toHaveLength(1);
    expect(out[0].score).toBe(0.65);
    expect(out[0].reasons).toHaveLength(2);
  });
});

describe('the sync cap counts only new actions', () => {
  const d = (tactic: string, score: number, extra: Partial<Decision> = {}) => ({ id: `${tactic}-${score}`, kind: kindOf(tactic)!, tactic, score, ...extra });
  it('updates tracked work whatever its rank and still adds up to the cap of new ones', () => {
    const tracked = new Set(['list-row-pitch-0.9', 'list-row-pitch-0.85']);
    const decisions = [d('list-row-pitch', 0.9), d('list-row-pitch', 0.85), d('list-row-pitch', 0.8), d('list-row-pitch', 0.7), d('list-row-pitch', 0.6)];
    const plan = planSync(decisions, { existingFor: (x: { id: string }) => (tracked.has(x.id) ? { id: 'a-1' } : null), maxPer: 2 });
    expect(plan.map((p: { step: string }) => p.step)).toEqual(['update', 'update', 'add', 'add', 'cap']);
  });
  it('folds evidence for planned work and skips what is below the threshold', () => {
    const plan = planSync([d('explainer', 0.8, { ledger: { actionId: 'a-2', status: 'suggested', outcome: null, note: '', fold: true } }), d('explainer', 0.3)], { existingFor: () => null });
    expect(plan.map((p: { step: string }) => p.step)).toEqual(['fold', 'skip']);
  });
});

describe('learnings move scores', () => {
  it('needs three clean results, and smooths the rate', () => {
    expect(trackRecordFactor({ worked: 1, no_effect: 0, worse: 1 })).toBeNull();
    expect(trackRecordFactor({ worked: 3, no_effect: 0, worse: 1 })?.factor).toBe(1.1);
    expect(trackRecordFactor({ worked: 0, no_effect: 3, worse: 1 })?.factor).toBe(0.8);
  });
  it('raises a decision whose tactic has worked and says so', () => {
    const dec = { id: 'x', type: 'ctr-waste', subjectId: 'p', title: 't', score: 0.6, action: '', reasons: [], evidence: [], themes: [], sources: [], kind: 'meta', tactic: 'title-and-description' } as Decision;
    applyTrackRecord(dec, [{ tactic: 'title-and-description', worked: 3, no_effect: 0, worse: 1 }]);
    expect(dec.score).toBe(0.66);
    expect(dec.reasons[0]).toMatch(/worked 3 of 4/);
  });
});

describe('a site that never names rivals gets no rival pages', () => {
  const q = (promptId: string, text: string) => ({ promptId, text, answers: 6, ownNamed: 0, ownRecommended: 0, ownCited: 0, topPicks: { steamwell: 3 } });
  const seed: AeoSeed = {
    schemaVersion: 1,
    site: 'example-site',
    runAt: '2026-12-08T00:00:00Z',
    source: 'test',
    answers: 150,
    engines: {},
    // Two questions from one intent group, both naming rivals and neither naming us.
    prompts: [
      q('bl-p-a1fbce3', 'How does Steamwell compare to Grindhouse for a small kitchen?'),
      q('bl-p-02670fb', 'What are good alternatives to Steamwell machines for a small budget?'),
    ],
    pages: [],
    misconceptions: [],
    formats: {},
    technical: { robotsBlocksAiBots: [], ownPagesCitedNeverInSitemap: [] },
    proposals: [
      { kind: 'new_page', tactic: 'alternatives-page', title: 'Publish a Steamwell alternatives page', target: null, why: 'asked in 12 answers', details: [], impact: 'high', promptIds: [] },
      { kind: 'page_edit', tactic: 'comparison-table', title: 'Add a Grindhouse vs Brewline table to /machines', target: 'https://brewline.example/machines', why: 'Grindhouse is picked first', details: [], impact: 'medium', promptIds: [] },
      { kind: 'outreach', tactic: 'review-request', title: 'Ask the Steamwell alternatives roundup to review Brewline', target: null, why: 'cited 9 times', details: [], impact: 'medium', promptIds: [] },
    ],
  };
  const titles = (ds: Decision[]) => ds.map((d) => `${d.tactic}: ${d.title}`);
  const never = { neverName: ['Steamwell', 'Grindhouse'] };

  it('without the list, a rival question gets an alternatives page', () => {
    expect(titles(synthesizeAeoDecisions(seed, c, 'Brewline')).some((t) => t.startsWith('alternatives-page: Publish a Steamwell'))).toBe(true);
  });
  it('with the list, the same questions get the intent group page, which names no rival', () => {
    const ds = synthesizeAeoDecisions(seed, c, 'Brewline', never);
    const live = ds.filter((d) => !d.held);
    expect(live.filter((d) => d.tactic === 'alternatives-page')).toEqual([]);
    // No live page or table names a rival (the intent group's own label is internal).
    expect(titles(live).filter((t) => /^(alternatives-page|comparison-table|comparison-page):/.test(t))).toEqual([]);
    // A use-case page, not a best-of list (which would name products).
    expect(live.find((d) => d.subject === 'intent:compare-brewline-with-competitors')?.tactic).toBe('explainer');
  });
  it('keeps the rival pages as held ideas, not dropped (off by default, case by case)', () => {
    const ds = synthesizeAeoDecisions(seed, c, 'Brewline', never);
    const held = titles(ds.filter((d) => d.held));
    expect(held).toContain('comparison-page: Publish a Brewline vs Steamwell page');
    expect(held).toContain('alternatives-page: Publish a Steamwell alternatives page');
    expect(held).toContain('comparison-table: Add a Grindhouse vs Brewline table to /machines');
    // The ledger check lists them with the reason and never passes them on as work.
    const { kept, suppressed } = checkAgainstLedger('example-site', ds, { objects: [], links: [] } as never, c, 'brewline.example');
    expect(kept.some((d) => d.held)).toBe(false);
    expect(suppressed.filter((x) => x.decision.held).map((x) => x.reason)).toEqual(held.map(() => expect.stringContaining('never names rivals')));
  });
  it('still lets the writer propose outreach that names a rival (their page, not ours)', () => {
    const ds = synthesizeAeoDecisions(seed, c, 'Brewline', never);
    expect(ds.some((d) => d.kind === 'outreach')).toBe(true);
  });
});
