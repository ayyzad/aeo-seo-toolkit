/**
 * Derive Opportunity entities from PageObservations.
 */

import { opportunityIdOf, pageIdFromSlug } from './ids.js';
import type {
  Ga4OrganicMetrics,
  GscPageMetrics,
  Opportunity,
  OpportunityType,
  PageObservation,
  SiteId,
} from './types.js';

export interface OpportunityRules {
  minImpressions: number;
  lowCtr: number;
  goodEngagement: number;
  weakEngagement: number;
  minSessionsForEngagement: number;
  minSessionsForScale: number;
  /** Site CTR curve; when it answers, low CTR means < curveRatio × the CTR pages at this position normally get. */
  expectedCtr?: (position: number) => number | null;
  /** Default 0.5 */
  curveRatio?: number;
}

export const DEFAULT_OPPORTUNITY_RULES: OpportunityRules = {
  minImpressions: 50,
  lowCtr: 0.01,
  goodEngagement: 0.5,
  weakEngagement: 0.35,
  minSessionsForEngagement: 5,
  minSessionsForScale: 10,
};

/**
 * Classify opportunity types for a single page observation (may return several).
 */
export function classifyPageOpportunities(
  obs: PageObservation,
  rules: OpportunityRules = DEFAULT_OPPORTUNITY_RULES,
): Opportunity[] {
  const pageId = pageIdFromSlug(obs.page.id);
  if (!pageId) return [];

  const gsc = obs.gsc;
  const ga = obs.ga4;
  const windowId = obs.window.id;
  const siteId = obs.page.siteId;
  const types: Array<{ type: OpportunityType; reasons: string[]; score: number }> = [];

  const imp = gsc?.impressions ?? 0;
  const ctr = gsc?.ctr ?? 0;
  const clicks = gsc?.clicks ?? 0;
  const sessions = ga?.sessions ?? 0;
  const eng = ga?.engagementRate ?? 0;

  const position = gsc?.position ?? 0;
  const expected = rules.expectedCtr && position > 0 ? rules.expectedCtr(position) : null;
  const lowCtrThreshold = expected !== null && expected > 0 ? expected * (rules.curveRatio ?? 0.5) : rules.lowCtr;
  const lowCtr = ctr < lowCtrThreshold;

  if (imp >= rules.minImpressions && lowCtr) {
    types.push({
      type: 'ctr-waste',
      reasons: [
        expected !== null && expected > 0
          ? `${imp} impressions at ${(ctr * 100).toFixed(1)}% CTR vs ${(expected * 100).toFixed(1)}% expected at position ${position.toFixed(1)} (site curve) — ≈${Math.round((expected - ctr) * imp)} clicks lost`
          : `${imp} impressions with ${(ctr * 100).toFixed(1)}% SERP CTR (threshold ${(rules.lowCtr * 100).toFixed(0)}%)`,
      ],
      score: Math.min(1, imp / 2000) * 0.7 + (1 - Math.min(ctr / lowCtrThreshold, 1)) * 0.3,
    });
  }

  if (sessions >= rules.minSessionsForEngagement && eng < rules.weakEngagement) {
    types.push({
      type: 'content-gap',
      reasons: [
        `${sessions} organic sessions at ${(eng * 100).toFixed(0)}% engagement (weak < ${(rules.weakEngagement * 100).toFixed(0)}%)`,
      ],
      score: 0.4 + Math.min(sessions / 50, 1) * 0.3 + (rules.weakEngagement - eng) * 0.3,
    });
  }

  if (sessions >= rules.minSessionsForScale && eng >= rules.goodEngagement) {
    types.push({
      type: 'scale',
      reasons: [
        `${sessions} sessions · ${(eng * 100).toFixed(0)}% engaged — double down (internal links, cluster spokes)`,
      ],
      score: 0.35 + Math.min(sessions / 40, 1) * 0.4 + Math.min(eng, 1) * 0.25,
    });
  }

  if (
    imp >= rules.minImpressions &&
    lowCtr &&
    sessions >= rules.minSessionsForEngagement &&
    eng >= rules.goodEngagement
  ) {
    types.push({
      type: 'snippet-gap',
      reasons: [
        'High SERP visibility / low CTR but solid on-page engagement — fix title & meta first',
      ],
      score: 0.85 + Math.min(imp / 3000, 1) * 0.15,
    });
  }

  if (types.length === 0) {
    if (imp < rules.minImpressions && clicks < 3 && sessions < rules.minSessionsForEngagement) {
      types.push({
        type: 'thin',
        reasons: ['Insufficient GSC/GA volume to act confidently'],
        score: 0.05,
      });
    }
  }

  return types.map(({ type, reasons, score }) =>
    makeOpportunity({
      type,
      pageId,
      siteId,
      windowId,
      score,
      reasons,
      gsc,
      ga,
    }),
  );
}

export function classifyAllOpportunities(
  observations: PageObservation[],
  rules?: OpportunityRules,
): Opportunity[] {
  const all = observations.flatMap((o) => classifyPageOpportunities(o, rules));
  all.sort((a, b) => b.score - a.score);
  return all;
}

function makeOpportunity(args: {
  type: OpportunityType;
  pageId: string;
  siteId: SiteId;
  windowId: string;
  score: number;
  reasons: string[];
  gsc: GscPageMetrics | null | undefined;
  ga: Ga4OrganicMetrics | null | undefined;
}): Opportunity {
  const sources: Opportunity['sources'] = ['derived'];
  if (args.gsc) sources.unshift('gsc');
  if (args.ga) sources.push('ga4');

  return {
    id: opportunityIdOf(args.pageId, args.type, args.windowId),
    type: args.type,
    pageId: args.pageId,
    siteId: args.siteId,
    windowId: args.windowId,
    score: Math.round(Math.min(1, Math.max(0, args.score)) * 1000) / 1000,
    reasons: args.reasons,
    sources: [...new Set(sources)],
  };
}
