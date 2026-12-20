/**
 * Local business rules (siteType "local"), from ontology/ingest/local.ts:
 * - a page shows another phone number, its LocalBusiness markup disagrees, or it lacks the address or phone:
 *   one `nap-fix` per page (accuracy: AI answers and map results repeat whatever the pages say);
 * - the home page has no LocalBusiness markup: `schema-markup`;
 * - the business is missing from, or low in, the map results for its own searches: one `directory-listing`
 *   (complete and verify the Google Business Profile); far fewer reviews than the rivals there: one `review-request`.
 */
import { opportunityOntId } from '../../ontology/ids.js';
import type { GraphBuilder } from '../../ontology/graph.js';
import type { Decision, DecisionEvidence } from '../../ontology/types.js';
import type { OntId } from '../../ontology/ids.js';
import type { NapExpected, NapPageFinding } from '../../shared/local/nap.js';
import type { MapPackResult } from '../../shared/local/types.js';

/** Where a business profile is edited: the target the profile actions share, so they track as one piece of work. */
export const BUSINESS_PROFILE_URL = 'https://business.google.com/';

const pathOf = (url: string) => {
  try {
    return new URL(url).pathname || '/';
  } catch {
    return url;
  }
};
const round = (x: number) => Math.round(Math.min(1, x) * 1000) / 1000;
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : 0;
};

export function synthesizeLocalDecisions(g: GraphBuilder, windowId: string | null): Decision[] {
  const win = windowId || 'unknown';
  const out: Decision[] = [];
  const obs = g.objectsOfType('Observation').filter((o) => o.props.source === 'local');
  const aboutOf = (id: OntId) => g.linksOfType('about').filter((l) => l.from === id).map((l) => l.to);

  const add = (d: Omit<Decision, 'id' | 'themes'> & { supports: OntId[]; targets: OntId[] }) => {
    const id = opportunityOntId('local-gap', `${d.subjectId}:${d.tactic}`, win);
    g.ensure(id, 'Opportunity', d.title, { type: 'local-gap', score: d.score, action: d.action, tactic: d.tactic });
    for (const t of d.targets) if (g.has(t)) g.link('targets', id, t);
    for (const s of d.supports) g.link('supports', s, id);
    const { supports: _s, targets: _t, ...rest } = d;
    out.push({ ...rest, id, themes: [] });
  };

  // 1. Each page: what it shows of the name, address and phone, and what its markup says.
  for (const o of obs.filter((x) => x.props.check === 'nap')) {
    const p = o.props as unknown as NapPageFinding & { expected: NapExpected };
    if (!p.status || p.status >= 400) continue; // unreachable pages are reported by the command, not guessed at
    const [pageId] = aboutOf(o.id);
    if (!pageId) continue;
    const reasons: string[] = [];
    const evidence: DecisionEvidence[] = [];
    let score = 0;
    if (p.otherPhones.length) {
      score = Math.max(score, 0.8);
      reasons.push(`Shows ${p.otherPhones.join(', ')}; the business's number is ${p.expected.phone}`);
    }
    if (p.schema === 'differs') {
      score = Math.max(score, 0.75);
      reasons.push(`LocalBusiness markup says ${p.schemaDiffers.join('; ')}`);
    }
    const missing = [!p.showsAddress && 'address', !p.showsPhone && 'phone'].filter(Boolean) as string[];
    if (missing.length) {
      score = Math.max(score, 0.6);
      reasons.push(`Does not show the ${missing.join(' or ')} (${missing.includes('address') ? p.expected.address : p.expected.phone})`);
    }
    if (score) {
      evidence.push({ source: 'site', objectId: o.id, summary: reasons.join('; ') });
      add({
        type: 'local-gap',
        subjectId: pageId,
        title: `Make ${pathOf(p.url)} show the business's name, address and phone exactly as everywhere else`,
        score: round(score),
        action: `Edit ${pathOf(p.url)} so it shows ${p.expected.name}, ${p.expected.address}, ${p.expected.city}, ${p.expected.phone}, the same way as every listing.`,
        reasons,
        evidence,
        sources: ['site'],
        kind: 'accuracy',
        tactic: 'nap-fix',
        target: p.url,
        supports: [o.id],
        targets: [pageId],
      });
    }
    if (p.schema === 'missing' && pathOf(p.url) === '/') {
      add({
        type: 'local-gap',
        subjectId: pageId,
        title: 'Add LocalBusiness markup (name, address, phone, hours) to the home page',
        score: 0.55,
        action: 'Add schema.org LocalBusiness JSON-LD (the most specific type that fits) with the name, address, phone, opening hours and the profile links.',
        reasons: ['The home page has no LocalBusiness markup, so search and AI engines have to guess the details from the text'],
        evidence: [{ source: 'site', objectId: o.id, summary: 'no LocalBusiness JSON-LD on the home page' }],
        sources: ['site'],
        kind: 'page_edit',
        tactic: 'schema-markup',
        target: p.url,
        supports: [o.id],
        targets: [pageId],
      });
    }
  }

  // 2. Map results: one profile action and one reviews action, each carrying every query it would move.
  const maps = obs.filter((x) => x.props.check === 'map-pack');
  if (maps.length) {
    const results = maps.map((o) => ({ o, r: o.props as unknown as MapPackResult }));
    const site = maps[0] && aboutOf(maps[0].id)[0];
    const subjectId = site ?? 'local:profile';
    const absent = results.filter(({ r }) => r.ownRank === null && r.listings.some((l) => !l.own));
    const low = results.filter(({ r }) => r.ownRank !== null && r.ownRank > 3);
    if (absent.length || low.length) {
      const reasons = [
        ...absent.map(({ r }) => `Not in the map results for "${r.query}" (${r.listings.filter((l) => !l.own).slice(0, 3).map((l) => l.name).join(', ')} are)`),
        ...low.map(({ r }) => `Position ${r.ownRank} for "${r.query}", below the three-place map pack`),
      ];
      add({
        type: 'local-gap',
        subjectId,
        title: 'Claim, verify and complete the Google Business Profile',
        score: round(0.55 + 0.08 * absent.length + 0.04 * low.length),
        action: 'Verify the profile, then fill every field: primary and secondary categories, hours, services or products, photos, the website link, and the same name, address and phone as the site.',
        reasons,
        evidence: [...absent, ...low].map(({ o, r }) => ({ source: 'serp' as const, objectId: o.id, summary: `${r.query}: ${r.ownRank === null ? 'absent' : `position ${r.ownRank}`}` })),
        sources: ['serp'],
        kind: 'outreach',
        tactic: 'directory-listing',
        target: BUSINESS_PROFILE_URL,
        supports: [...absent, ...low].map(({ o }) => o.id),
        targets: site ? [site] : [],
      });
    }
    // Reviews: ours against the median of the rivals that show for the same searches.
    const ownReviews = results.flatMap(({ r }) => r.listings.filter((l) => l.own && l.reviews != null).map((l) => l.reviews!));
    const rivalReviews = results.flatMap(({ r }) => r.listings.filter((l) => !l.own && l.reviews != null).map((l) => l.reviews!));
    if (ownReviews.length && rivalReviews.length >= 3) {
      const ours = Math.max(...ownReviews);
      const theirs = median(rivalReviews);
      if (ours < theirs / 2) {
        add({
          type: 'local-gap',
          subjectId,
          title: `Ask recent customers for reviews (${ours} against a median of ${theirs} for the businesses beside it)`,
          score: round(0.5 + Math.min(0.3, (theirs - ours) / Math.max(theirs, 1) / 3)),
          action: 'Send each recent customer one short, personal request with the direct review link. Never offer anything for a review, and never filter who gets asked.',
          reasons: [`${ours} reviews; the rivals in the same map results have a median of ${theirs}`],
          evidence: results.map(({ o, r }) => ({ source: 'serp' as const, objectId: o.id, summary: `${r.query}: ${r.listings.map((l) => `${l.own ? '(us) ' : ''}${l.name} ${l.reviews ?? '?'}`).join(', ')}` })),
          sources: ['serp'],
          kind: 'outreach',
          tactic: 'review-request',
          target: BUSINESS_PROFILE_URL,
          supports: results.map(({ o }) => o.id),
          targets: site ? [site] : [],
        });
      }
    }
  }
  return out;
}
