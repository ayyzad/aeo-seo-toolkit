/**
 * Every decision checked against the action ledger (sites/<site>/actions.json) and its learnings,
 * so the ontology never suggests work we already have, work whose result we are still waiting
 * for, or a tactic that already failed on the same target.
 *
 * SEO decision types are mapped onto the ledger's vocabulary here so they can be compared and,
 * later, tracked: one vocabulary across SEO and AEO.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getSiteDir } from '../shared/sites/registry.js';
import { canonPage, isPageSubject, kindOf, subjectOf, type Canonical } from '../ontology/canonical.js';
import type { Decision, OntGraph } from '../ontology/types.js';

/** SEO decision type → ledger kind and tactic (null: informational, not tracked as work). */
export const SEO_TO_LEDGER: Record<string, { kind: string; tactic: string } | null> = {
  'ctr-waste': { kind: 'meta', tactic: 'title-and-description' },
  'snippet-gap': { kind: 'meta', tactic: 'title-and-description' },
  'content-gap': { kind: 'page_edit', tactic: 'section-expansion' },
  'keyword-gap': { kind: 'new_page', tactic: 'explainer' },
  'white-space-angle': { kind: 'new_page', tactic: 'explainer' },
  'competitive-messaging': { kind: 'page_edit', tactic: 'direct-answer-opener' },
  'community-pain': { kind: 'community', tactic: 'disclosed-reply' },
  scale: { kind: 'content', tactic: 'refresh' },
  'conversion-gap': { kind: 'page_edit', tactic: 'direct-answer-opener' },
  'channel-yield': null,
  thin: null,
};

interface LedgerAction {
  id: string;
  subject?: string;
  originalTarget?: string | null;
  kind: string;
  tactic: string | null;
  target: string | null;
  title: string;
  status: string;
  outcome: string | null;
  doneAt: string | null;
  checks?: Array<{ due: string; verdict: string }>;
}

export function checkAgainstLedger(
  siteId: string,
  decisions: Decision[],
  graph: OntGraph,
  canonical: Canonical,
  host: string,
): { kept: Decision[]; suppressed: Array<{ decision: Decision; reason: string }> } {
  const dir = getSiteDir(siteId);
  const ledgerPath = resolve(dir, 'actions.json');
  const actions: LedgerAction[] = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, 'utf8')).actions : [];
  const learnedPath = resolve(dir, 'learnings.json');
  const learned = existsSync(learnedPath) ? JSON.parse(readFileSync(learnedPath, 'utf8')) : {};
  const doNotRepeat: Array<{ subject?: string; target: string | null; originalTarget?: string | null; kind: string; tactic: string | null }> = learned.doNotRepeat ?? [];
  const tacticRecords: Array<{ tactic: string | null; worked: number; no_effect: number; worse: number }> = learned.tactics ?? [];
  const subjectOfAction = (a: LedgerAction) => a.subject ?? subjectOf(canonical, a);
  const urlOf = new Map(graph.objects.filter((o) => o.type === 'Page').map((o) => [o.id, (o.props as Record<string, unknown>)?.url as string | undefined]));
  const today = new Date().toISOString().slice(0, 10);

  const kept: Decision[] = [];
  const suppressed: Array<{ decision: Decision; reason: string }> = [];
  // A search for a rival's own product ("grindhouse burr set", "cuppa login") is navigational: nobody
  // searching it wants us. Comparison searches ("vs", "alternatives", "like") are kept.
  const rivalNames = canonical.brands.filter((b) => b.role === 'competitor').flatMap((b) => [b.name, ...b.aliases]).map((n) => n.toLowerCase());
  const navigationalForRival = (d: Decision) => {
    // Only a gap a rival ranks for; a keyword we already rank for is our own page's work.
    if (d.type !== 'keyword-gap' || d.intent || d.kind === 'page_edit') return false;
    const kw = (d.title.match(/[“"]([^”"]+)[”"]/)?.[1] ?? '').toLowerCase();
    return !!kw && rivalNames.some((n) => new RegExp(`(^|\\b)${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\b|$)`).test(kw)) && !/\b(vs|versus|alternative|alternatives|like|similar|instead|compare|better than)\b/.test(kw);
  };
  for (const d of decisions) {
    // Held by a site rule (decisions/rules/aeo): listed with its reason, never a suggestion.
    if (d.held) {
      suppressed.push({ decision: d, reason: d.held });
      continue;
    }
    if (navigationalForRival(d)) {
      suppressed.push({ decision: d, reason: "a search for a rival's own product (navigational), not a gap we can win" });
      continue;
    }
    // Map SEO decisions into the shared vocabulary and onto a canonical page.
    if (!d.kind) {
      const m = SEO_TO_LEDGER[d.type];
      if (m === null) {
        kept.push(d);
        continue;
      }
      if (m) Object.assign(d, m);
    }
    if (d.target === undefined) {
      const url = urlOf.get(d.subjectId) ?? (d.subjectId.startsWith('page:') ? `${host}/blog/${d.subjectId.split(':').pop()}` : null);
      d.target = url ? canonPage(canonical, url) : null;
    }
    // The same work is the same subject with the same tactic, whatever the title or the run.
    d.subject ??= subjectOf(canonical, { kind: d.kind, tactic: d.tactic, target: d.target, title: d.title, subjectId: d.subjectId, promptIds: d.promptIds, intent: d.intent });
    // Closed work (dismissed, superseded) does not hold anything back.
    const same = actions.filter((a) => kindOf(a.tactic) === kindOf(d.tactic) && subjectOfAction(a) === d.subject && !['dismissed', 'superseded'].includes(a.status));
    // A failed tactic counts only on the exact page it was tried on, not on a page it now redirects to.
    const failed = doNotRepeat.find(
      (x) => x.tactic === d.tactic && (isPageSubject(d.subject) ? !!d.target && (x.originalTarget ?? x.target) === d.target : (x.subject ?? null) === d.subject),
    );
    const open = same.find((a) => a.tactic === d.tactic && ['suggested', 'in_progress', 'sent'].includes(a.status));
    const waiting = same.find((a) => a.tactic === d.tactic && a.doneAt && !a.outcome && (a.checks ?? []).some((c) => c.verdict === 'pending'));
    const tried = same.find((a) => a.tactic === d.tactic && a.outcome && (!isPageSubject(d.subject) || (a.originalTarget ?? a.target) === d.target));
    if (failed) {
      suppressed.push({ decision: d, reason: `${d.kind}/${d.tactic} already failed on ${d.subject}; try a different tactic` });
      continue;
    }
    if (waiting) {
      const due = (waiting.checks ?? []).filter((c) => c.verdict === 'pending').map((c) => c.due).sort()[0];
      suppressed.push({ decision: d, reason: `already done (${waiting.id}); waiting for its result${due ? `, check ${due < today ? 'overdue since' : 'due'} ${due}` : ''}` });
      continue;
    }
    // A keyword gap on an intent group that already has a new page in the ledger (any format) is
    // more evidence for that page, not a second page.
    const foldInto = d.type === 'keyword-gap' && d.kind === 'new_page' && !open ? same.find((a) => ['suggested', 'in_progress'].includes(a.status)) : undefined;
    if (foldInto) d.ledger = { actionId: foldInto.id, status: foldInto.status, outcome: null, note: `more search demand for ${foldInto.id}`, fold: true };
    else if (open) d.ledger = { actionId: open.id, status: open.status, outcome: null, note: 'already in the ledger' };
    else if (tried) d.ledger = { actionId: tried.id, status: tried.status, outcome: tried.outcome, note: `tried before: ${tried.outcome}` };
    else if (same.length) d.ledger = { actionId: same[0].id, status: same[0].status, outcome: same[0].outcome, note: `other work on this subject: ${same.map((a) => `${a.tactic} (${a.outcome ?? a.status})`).join(', ')}` };
    applyTrackRecord(d, tacticRecords);
    kept.push(d);
  }
  return { kept, suppressed };
}

/**
 * A tactic's measured record moves its score: what worked before ranks higher, what did not ranks
 * lower. Only clean results count (learnings.json already leaves out results that overlapped a
 * site-wide event), nothing moves before 3 of them, and the rate is smoothed so one result cannot
 * swing it: factor = 0.7 + 0.6 × (worked + 1) / (measured + 2), between 0.7 and 1.3.
 */
export function trackRecordFactor(rec: { worked: number; no_effect: number; worse: number } | undefined): { worked: number; measured: number; factor: number } | null {
  if (!rec) return null;
  const measured = rec.worked + rec.no_effect + rec.worse;
  if (measured < 3) return null;
  const factor = Math.round((0.7 + (0.6 * (rec.worked + 1)) / (measured + 2)) * 100) / 100;
  return { worked: rec.worked, measured, factor };
}
export function applyTrackRecord(d: Decision, records: Array<{ tactic: string | null; worked: number; no_effect: number; worse: number }>): void {
  if (!d.tactic) return;
  // Records are per tactic: each tactic has one kind, so rows for the same tactic add up.
  const rows = records.filter((r) => r.tactic === d.tactic);
  const t = trackRecordFactor(rows.length ? rows.reduce((a, r) => ({ worked: a.worked + r.worked, no_effect: a.no_effect + r.no_effect, worse: a.worse + r.worse }), { worked: 0, no_effect: 0, worse: 0 }) : undefined);
  if (!t || t.factor === 1) return;
  d.score = Math.round(Math.min(1, d.score * t.factor) * 1000) / 1000;
  d.trackRecord = t;
  d.reasons.push(`Track record: ${d.tactic} worked ${t.worked} of ${t.measured} measured times (score ×${t.factor})`);
}
