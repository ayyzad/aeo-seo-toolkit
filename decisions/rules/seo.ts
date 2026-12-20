/**
 * Multi-source opportunity synthesis — the decision layer.
 */

import {
  opportunityOntId,
  pageOntId,
  themeOntId,
  pageIdFromSlug,
} from '../../ontology/ids.js';
import { MIN_RATE_SAMPLE, proportion, type Proportion } from '../../shared/seo/proportion.js';
import { canonicalPagePath } from '../../shared/seo/ids.js';
import { classifyQueryIntent, type QueryIntent } from '../../shared/keyword-intel/intent.js';
import { siteIntentBrands } from '../../shared/keyword-intel/site-brands.js';
import { loadOntologyMaps } from '../../ontology/maps.js';
import { canonPage, keywordDedupeKey, loadCanonical, type IntentEntry } from '../../ontology/canonical.js';
import type { GraphBuilder } from '../../ontology/graph.js';
import type { Decision, DecisionEvidence, MetricSource, OpportunityType } from '../../ontology/types.js';

interface PageMetrics {
  pageId: string;
  pageOntId: string;
  impressions: number;
  clicks: number;
  ctr: number;
  position: number;
  sessions: number;
  engagementRate: number;
  keyEvents: number;
  /**
   * Attributed visits and conversions for the page, from an attribution seed (observation source
   * 'singular': any all-channel attribution export; `metrics.conversions`, or the older
   * `metrics.storeTaps`), else from the GA4 conversion join (a 'ga4' observation carrying
   * `metrics.allChannelSessions` + `metrics.conversions`, see shared/seo/snapshot.ts). 0 when neither was
   * loaded; the rules then fall back to organic sessions and GA4 key events.
   */
  allChannelSessions: number;
  conversions: number;
  /** False when the seed's window predates a key-event repair, or the GA4 event has no data: its conversions are an artefact. */
  conversionsReliable: boolean;
  /** Which source supplied allChannelSessions / conversions. */
  conversionSource: 'singular' | 'ga4';
  themes: string[];
}

function collectPageMetrics(g: GraphBuilder, siteId: string): PageMetrics[] {
  const pages = g.objectsOfType('Page');
  const out: PageMetrics[] = [];

  for (const page of pages) {
    const pageId = String(page.props.pageId || '');
    if (!pageId) continue;

    let impressions = 0;
    let clicks = 0;
    let ctr = 0;
    let position = 0;
    let sessions = 0;
    let engagementRate = 0;
    let keyEvents = 0;
    let allChannelSessions = 0;
    let conversions = 0;
    let conversionsReliable = false;
    let conversionSource: 'singular' | 'ga4' = 'singular';
    // The GA4 conversion join, kept apart so an attribution seed (when there is a reliable one) wins.
    let ga4All = 0;
    let ga4Conversions = 0;
    let ga4Reliable = false;

    for (const l of g.linksOfType('about')) {
      if (l.to !== page.id) continue;
      const obs = g.get(l.from);
      if (!obs || obs.type !== 'Observation') continue;
      const m = (obs.props.metrics || {}) as Record<string, number>;
      if (obs.props.source === 'gsc') {
        impressions = m.impressions ?? 0;
        clicks = m.clicks ?? 0;
        ctr = m.ctr ?? 0;
        position = m.position ?? 0;
      }
      if (obs.props.source === 'ga4' && m.allChannelSessions !== undefined) {
        // The conversion join (all-channel sessions + the primary key event), not the organic landing row.
        ga4All = m.allChannelSessions ?? 0;
        ga4Conversions = m.conversions ?? 0;
        ga4Reliable = obs.props.conversionsReliable === true;
      } else if (obs.props.source === 'ga4') {
        sessions = m.sessions ?? 0;
        engagementRate = m.engagementRate ?? 0;
        keyEvents = m.keyEvents ?? 0;
      }
      if (obs.props.source === 'singular') {
        allChannelSessions = m.allChannelSessions ?? 0;
        conversions = m.conversions ?? m.storeTaps ?? 0;
        conversionsReliable = (obs.props.conversionsReliable ?? obs.props.tapsReliable) === true;
      }
    }

    if (!(conversionsReliable && allChannelSessions > 0) && ga4Reliable && ga4All > 0) {
      allChannelSessions = ga4All;
      conversions = ga4Conversions;
      conversionsReliable = true;
      conversionSource = 'ga4';
    }

    const themes = g
      .linksOfType('expressesTheme')
      .filter((l) => l.from === page.id)
      .map((l) => l.to.replace(/^theme:/, ''));

    out.push({
      pageId,
      pageOntId: page.id,
      impressions,
      clicks,
      ctr,
      position,
      sessions,
      engagementRate,
      keyEvents,
      allChannelSessions,
      conversions,
      conversionsReliable,
      conversionSource,
      themes,
    });
  }

  return out;
}

interface ThemeCounts {
  ads: Map<string, number>;
  reddit: Map<string, number>;
  exa: Map<string, number>;
  social: Map<string, number>;
  /** Competitor assets per kind, for share-of-coverage rules. */
  totals: { ads: number; reddit: number; exa: number; social: number };
}

function themeAssetCounts(g: GraphBuilder): ThemeCounts {
  const ads = new Map<string, number>();
  const reddit = new Map<string, number>();
  const exa = new Map<string, number>();
  const social = new Map<string, number>();
  const totals = { ads: 0, reddit: 0, exa: 0, social: 0 };

  // Totals count competitor assets of each kind (themed or not).
  for (const o of g.objectsOfType('ContentAsset')) {
    const kind = String(o.props.assetKind || '');
    const platform = String(o.props.platform || '');
    if (o.props.role === 'own' || o.props.accountRole === 'own') continue;
    if (kind === 'ad') totals.ads++;
    else if (kind === 'reddit_item' || platform === 'reddit') totals.reddit++;
    else if (kind === 'web_page' || platform === 'web') totals.exa++;
    else if (kind === 'organic_post') totals.social++;
  }

  for (const l of g.linksOfType('expressesTheme')) {
    const asset = g.get(l.from);
    if (!asset || asset.type !== 'ContentAsset') continue;
    const code = l.to.replace(/^theme:/, '');
    const kind = String(asset.props.assetKind || '');
    const platform = String(asset.props.platform || '');
    const bump = (m: Map<string, number>) => m.set(code, (m.get(code) ?? 0) + 1);

    // Our own pages, ads and posts are not evidence about competitors.
    if (asset.props.role === 'own' || asset.props.accountRole === 'own') continue;

    if (kind === 'ad') bump(ads);
    else if (kind === 'reddit_item' || platform === 'reddit') bump(reddit);
    else if (kind === 'web_page' || platform === 'web') bump(exa);
    else if (kind === 'organic_post') bump(social);
  }

  return { ads, reddit, exa, social, totals };
}

/** Competitor social posts expressing a theme, best engagement first. */
function topSocialForTheme(
  g: GraphBuilder,
  code: string,
  limit = 3,
): Array<{ id: string; label: string; engagement: number; platform: string; username: string; url: string }> {
  const out: Array<{ id: string; label: string; engagement: number; platform: string; username: string; url: string }> = [];
  for (const l of g.linksOfType('expressesTheme')) {
    if (l.to !== themeOntId(code)) continue;
    const asset = g.get(l.from);
    if (!asset || asset.type !== 'ContentAsset' || asset.props.assetKind !== 'organic_post') continue;
    if (asset.props.accountRole === 'own') continue;
    const metrics = (asset.props.metrics ?? {}) as { engagement?: number };
    out.push({
      id: asset.id,
      label: asset.label ?? '',
      engagement: Number(metrics.engagement) || 0,
      platform: String(asset.props.platform || ''),
      username: String(asset.props.username || ''),
      url: String(asset.props.url || ''),
    });
  }
  return out.sort((a, b) => b.engagement - a.engagement).slice(0, limit);
}

/** The theme a decision hangs on when its keywords carry none: the first one the maps define. */
function defaultThemeCode(g: GraphBuilder): string {
  const first = g.objectsOfType('Theme')[0];
  return first ? first.id.replace(/^theme:/, '') : 'general';
}

/** Link an opportunity to a theme only when the theme exists in the graph. */
function linkTheme(g: GraphBuilder, oppId: string, code: string): void {
  const tid = themeOntId(code);
  if (g.has(tid)) g.link('targets', oppId, tid);
}

/**
 * What the whole site converts at: the bar a page has to clear before its conversion rate counts
 * as a signal rather than noise. Uses the attribution seed's all-channel sessions and conversions
 * when it has a reliable window, else GA4 key events per session.
 */
function conversionModel(pages: PageMetrics[]) {
  const attributed = (p: PageMetrics) => p.conversionsReliable && p.allChannelSessions > 0;
  const visitsOf = (p: PageMetrics) => (attributed(p) ? p.allChannelSessions : p.sessions);
  const conversionsOf = (p: PageMetrics) => (attributed(p) ? p.conversions : p.keyEvents);
  const sitePages = pages.filter((p) => visitsOf(p) > 0);
  const siteRate = proportion(
    sitePages.reduce((n, p) => n + Math.min(conversionsOf(p), visitsOf(p)), 0),
    sitePages.reduce((n, p) => n + visitsOf(p), 0),
  );
  const rateOf = (p: PageMetrics): Proportion | null =>
    visitsOf(p) >= MIN_RATE_SAMPLE ? proportion(Math.min(conversionsOf(p), visitsOf(p)), visitsOf(p)) : null;
  return { attributed, visitsOf, conversionsOf, siteRate, rateOf };
}

/**
 * AI-answer work on one of our pages, ranked by what that page is worth: the same +0.1 the SEO
 * rules give a page that converts above the site, plus a tie-break of up to +0.05 for its visits
 * (log scale, against the busiest page). A page we have no visits for, or work with no page of
 * ours, is left alone, so a site without GA4 ranks exactly as before. Run it on the AEO decisions
 * before mergeSameWork: an SEO decision on the same page already carries its bump, and the merge
 * keeps the higher score, so the bump is never counted twice.
 */
export function boostByPageValue(decisions: Decision[], g: GraphBuilder, siteId: string, domain: string): Decision[] {
  const pages = collectPageMetrics(g, siteId);
  const { visitsOf, conversionsOf, siteRate, rateOf } = conversionModel(pages);
  const byId = new Map(pages.map((p) => [p.pageId, p]));
  // The page's own path first (the home page has no slug), then the slug.
  const byPath = new Map<string, PageMetrics>();
  for (const p of pages) {
    const path = g.get(p.pageOntId)?.props.path;
    if (typeof path === 'string' && path) byPath.set(canonicalPagePath(path), p);
  }
  const busiest = Math.max(0, ...pages.map(visitsOf));
  const host = (h: string) => h.toLowerCase().replace(/^www\./, '');
  const ours = host(domain);

  for (const d of decisions) {
    if (!d.target) continue;
    let url: URL;
    try {
      url = new URL(d.target);
    } catch {
      continue;
    }
    if (host(url.hostname) !== ours) continue;
    const p = byPath.get(canonicalPagePath(d.target)) ?? byId.get(pageIdFromSlug(d.target));
    if (!p || visitsOf(p) <= 0 || busiest <= 0) continue;

    const pageRate = rateOf(p);
    const convertsAbove = !!pageRate && siteRate.reliable && pageRate.low > siteRate.rate;
    const traffic = 0.05 * (Math.log1p(visitsOf(p)) / Math.log1p(busiest));
    const bump = (convertsAbove ? 0.1 : 0) + traffic;
    d.score = Math.round(Math.min(1, d.score + bump) * 1000) / 1000;
    d.evidence.push({
      source: 'ga4',
      objectId: p.pageOntId,
      summary: `${visitsOf(p)} visits · ${conversionsOf(p)} conversion events${pageRate ? ` · ${fmtRate(pageRate)} vs site ${fmtPct(siteRate.rate)}` : ''}`,
    });
    if (!d.sources.includes('ga4')) d.sources.push('ga4');
    if (convertsAbove) d.reasons.push(`The page converts above the site: ${fmtRate(pageRate!)} vs ${fmtPct(siteRate.rate)} conversion events per visit`);
  }
  return decisions;
}

export function synthesizeDecisions(
  g: GraphBuilder,
  siteId: string,
  windowId: string | null,
): Decision[] {
  const pages = collectPageMetrics(g, siteId);
  const themeCounts = themeAssetCounts(g);
  const decisions: Decision[] = [];
  const win = windowId || 'unknown';

  const rules = {
    minImpressions: 50,
    lowCtr: 0.01,
    goodEngagement: 0.5,
    weakEngagement: 0.35,
    minSessionsEng: 5,
    minSessionsScale: 10,
  };

  const { attributed, visitsOf, conversionsOf, siteRate, rateOf } = conversionModel(pages);

  for (const p of pages) {
    const evidence: DecisionEvidence[] = [];
    const sources = new Set<MetricSource>();
    const themes = new Set(p.themes);
    const pageRate = rateOf(p);
    // A page whose conversion rate clears the site's (intervals, not point estimates)
    // is worth more per visit, so every decision about it ranks higher.
    const convertsAbove = !!pageRate && siteRate.reliable && pageRate.low > siteRate.rate;
    const valueBump = convertsAbove ? 0.1 : 0;

    if (p.impressions > 0 || p.clicks > 0) {
      sources.add('gsc');
      evidence.push({
        source: 'gsc',
        objectId: p.pageOntId,
        summary: `${p.impressions} imp · ${p.clicks} clicks · ${(p.ctr * 100).toFixed(1)}% CTR · pos ${p.position.toFixed(1)}`,
      });
    }
    if (p.sessions > 0) {
      sources.add('ga4');
      evidence.push({
        source: 'ga4',
        objectId: p.pageOntId,
        summary: `${p.sessions} sessions · ${(p.engagementRate * 100).toFixed(0)}% eng · ${p.keyEvents} key events`,
      });
    }
    if (attributed(p) && p.conversionSource === 'singular') {
      sources.add('singular');
      evidence.push({
        source: 'singular',
        objectId: p.pageOntId,
        summary: `${p.allChannelSessions} sessions (all channels) · ${p.conversions} conversion events${pageRate ? ` · ${fmtRate(pageRate)} vs site ${fmtPct(siteRate.rate)}` : ''}`,
      });
    } else if (attributed(p)) {
      sources.add('ga4');
      evidence.push({
        source: 'ga4',
        objectId: p.pageOntId,
        summary: `${p.allChannelSessions} sessions (all channels) · ${p.conversions} conversion events${pageRate ? ` · ${fmtRate(pageRate)} vs site ${fmtPct(siteRate.rate)}` : ''}`,
      });
    }

    // Multi-source theme boost from competitive intel
    let multiBoost = 0;
    for (const t of p.themes) {
      const hits = (themeCounts.ads.get(t) ? 1 : 0) + (themeCounts.reddit.get(t) ? 1 : 0) + (themeCounts.exa.get(t) ? 1 : 0);
      if (hits >= 2) multiBoost += 0.08;
      if (hits >= 1) {
        if (themeCounts.ads.get(t)) sources.add('ads');
        if (themeCounts.reddit.get(t)) sources.add('reddit');
        if (themeCounts.exa.get(t)) sources.add('exa');
      }
    }

    const push = (
      type: OpportunityType,
      score: number,
      title: string,
      action: string,
      reasons: string[],
      extraEvidence: DecisionEvidence[] = [],
    ) => {
      const id = opportunityOntId(type, p.pageOntId, win);
      g.ensure(id, 'Opportunity', title, {
        type,
        score,
        pageId: p.pageId,
        action,
      });
      g.link('targets', id, p.pageOntId);
      for (const t of p.themes) {
        const tid = themeOntId(t);
        if (g.has(tid)) {
          g.link('targets', id, tid);
          g.link('expressesTheme', id, tid);
        }
      }
      // Link observations as supports
      for (const l of g.linksOfType('about')) {
        if (l.to === p.pageOntId) g.link('supports', l.from, id);
      }

      decisions.push({
        id,
        type,
        subjectId: p.pageOntId,
        title,
        score: Math.round(Math.min(1, score + multiBoost + valueBump) * 1000) / 1000,
        action,
        reasons: convertsAbove ? [...reasons, `Converts above the site: ${fmtRate(pageRate!)} vs ${fmtPct(siteRate.rate)} conversion events per session`] : reasons,
        evidence: [...evidence, ...extraEvidence],
        themes: [...themes],
        sources: [...sources],
      });
    };

    // Prefer a single primary action per page when signals overlap:
    // snippet-gap (low CTR + good eng) supersedes raw ctr-waste;
    // scale only when CTR is healthy enough that promo isn't wasted.
    let primaryMetaAction = false;

    if (p.impressions >= rules.minImpressions && p.ctr < rules.lowCtr) {
      const base =
        Math.min(1, p.impressions / 2000) * 0.7 +
        (1 - Math.min(p.ctr / rules.lowCtr, 1)) * 0.3;
      if (
        p.sessions >= rules.minSessionsEng &&
        p.engagementRate >= rules.goodEngagement
      ) {
        push(
          'snippet-gap',
          0.85 + base * 0.15,
          `Fix title/meta: ${p.pageId}`,
          'optimize-meta',
          [
            'High SERP visibility / low CTR but healthy post-click engagement',
            multiBoost > 0 ? 'Theme also appears in competitive intel' : '',
          ].filter(Boolean),
        );
        primaryMetaAction = true;
      }
      // Don't double-emit ctr-waste when snippet-gap already covers the same action
      if (!primaryMetaAction) {
        push(
          'ctr-waste',
          base,
          `CTR waste: ${p.pageId}`,
          'optimize-meta',
          [`${p.impressions} impressions at ${(p.ctr * 100).toFixed(1)}% CTR`],
        );
      }
    }

    if (p.sessions >= rules.minSessionsEng && p.engagementRate < rules.weakEngagement) {
      push(
        'content-gap',
        0.45 + (rules.weakEngagement - p.engagementRate),
        `Improve on-page: ${p.pageId}`,
        'optimize-content',
        [
          `${p.sessions} sessions at only ${(p.engagementRate * 100).toFixed(0)}% engagement`,
        ],
      );
    }

    // Scale only when the SERP snippet isn't clearly broken — otherwise fix meta first.
    const outcomes = conversionsOf(p);
    if (
      p.sessions >= rules.minSessionsScale &&
      p.engagementRate >= rules.goodEngagement &&
      !primaryMetaAction
    ) {
      push(
        'scale',
        0.4 + Math.min(p.sessions / 40, 1) * 0.35 + Math.min(outcomes / 10, 1) * 0.2,
        `Scale / interlink: ${p.pageId}`,
        'internal-links+promo',
        [
          `Strong post-click (${(p.engagementRate * 100).toFixed(0)}% eng, ${outcomes} conversion events)`,
        ],
      );
    }

    // Visits that never convert: enough sessions to be sure, and a rate whose
    // upper bound sits under half the site's. The fix is the call to action on
    // the page, not its ranking.
    if (pageRate && siteRate.reliable && siteRate.rate > 0 && pageRate.high < siteRate.rate / 2) {
      push(
        'conversion-gap',
        0.45 + Math.min(visitsOf(p) / 200, 1) * 0.3,
        `Visits that don't convert: ${p.pageId}`,
        'cta-placement',
        [
          `${visitsOf(p)} sessions, ${conversionsOf(p)} conversion events (${fmtRate(pageRate)}) against a site rate of ${fmtPct(siteRate.rate)}`,
        ],
      );
    }
  }

  // Theme-level decisions from competitive and community sources (no page required).
  // Codes and labels come from the site's themes (ontology/maps/themes.json), so these rules are
  // not tied to any one category.
  const allThemeCodes = new Set([
    ...themeCounts.ads.keys(),
    ...themeCounts.reddit.keys(),
    ...themeCounts.exa.keys(),
    ...themeCounts.social.keys(),
  ]);

  for (const code of allThemeCodes) {
    const adN = themeCounts.ads.get(code) ?? 0;
    const redN = themeCounts.reddit.get(code) ?? 0;
    const exaN = themeCounts.exa.get(code) ?? 0;
    const label = g.get(themeOntId(code))?.label ?? code;

    // Community pain: people keep raising this theme in threads we scraped. Competitor ads that
    // never speak to it leave the angle open.
    if (redN >= 2) {
      const id = opportunityOntId('community-pain', themeOntId(code), win);
      const evidence: DecisionEvidence[] = [{ source: 'reddit', summary: `${redN} reddit assets express the "${label}" theme` }];
      if (adN === 0 && themeCounts.totals.ads > 0) {
        evidence.push({ source: 'ads', summary: `0 of ${themeCounts.totals.ads} competitor ads express "${label}"` });
      }
      g.ensure(id, 'Opportunity', `Community talks about: ${label}`, { type: 'community-pain', theme: code });
      linkTheme(g, id, code);
      decisions.push({
        id,
        type: 'community-pain',
        subjectId: themeOntId(code),
        title: `Content/AEO: answer what the community asks about ${label}`,
        score: 0.5 + Math.min(redN, 6) * 0.04,
        action: 'produce-or-hydrate',
        reasons: [
          `${redN} community threads or comments express this theme`,
          adN === 0 && themeCounts.totals.ads > 0 ? 'Competitor ads leave this angle open' : adN > 0 ? 'Also visible in competitor ads' : '',
        ].filter(Boolean),
        evidence,
        themes: [code],
        sources: adN ? ['reddit', 'ads'] : ['reddit'],
      });
    }

    // White space = people discuss it, competitors barely cover it, not "they cover it and we noticed".
    const exaShare = themeCounts.totals.exa > 0 ? exaN / themeCounts.totals.exa : 0;
    if (redN >= 1 && adN === 0 && themeCounts.totals.exa >= 5 && exaShare < 0.15) {
      const id = opportunityOntId('white-space-angle', themeOntId(code), win);
      g.ensure(id, 'Opportunity', `White space: ${label}`, { type: 'white-space-angle' });
      linkTheme(g, id, code);
      const evidence: DecisionEvidence[] = [
        { source: 'exa', summary: `${exaN} of ${themeCounts.totals.exa} competitor pages (${(exaShare * 100).toFixed(0)}%) touch ${label}` },
        { source: 'reddit', summary: `${redN} reddit assets express the "${label}" theme` },
      ];
      if (themeCounts.totals.ads > 0) evidence.push({ source: 'ads', summary: `0 of ${themeCounts.totals.ads} competitor ads express "${label}"` });
      decisions.push({
        id,
        type: 'white-space-angle',
        subjectId: themeOntId(code),
        title: `White-space angle: ${label}`,
        score: 0.5,
        action: 'produce-or-hydrate',
        reasons: [
          `Only ${(exaShare * 100).toFixed(0)}% of competitor pages touch ${label}`,
          `The community discusses it (${redN} threads or comments)`,
          ...(themeCounts.totals.ads > 0 ? ['Paid creative never leads with it'] : []),
        ],
        evidence,
        themes: [code],
        sources: themeCounts.totals.ads > 0 ? ['exa', 'reddit', 'ads'] : ['exa', 'reddit'],
      });
    }

    // Creative angles: what competitors' best-performing organic posts on this theme look like.
    const topPosts = topSocialForTheme(g, code);
    if (topPosts.length >= 2 && topPosts[0].engagement >= 100) {
      const id = opportunityOntId('competitive-messaging', `social:${code}`, win);
      g.ensure(id, 'Opportunity', `Creative angle: ${label}`, { type: 'competitive-messaging', theme: code });
      linkTheme(g, id, code);
      for (const post of topPosts) g.link('supports', post.id, id);
      decisions.push({
        id,
        type: 'competitive-messaging',
        subjectId: themeOntId(code),
        title: `Creative angle: competitors' top "${label}" posts (${topPosts[0].engagement.toLocaleString()} engagement)`,
        score: Math.min(0.7, 0.4 + Math.log10(topPosts[0].engagement) * 0.08),
        action: 'creative-angle',
        reasons: ['Competitor organic posts on this theme earn real engagement: borrow the format, not the claim'],
        evidence: topPosts.map((p) => ({
          source: 'social' as const,
          objectId: p.id,
          summary: `${p.platform} @${p.username} · ${p.engagement.toLocaleString()} eng · ${p.label.slice(0, 70)}${p.url ? ` · ${p.url}` : ''}`,
        })),
        themes: [code],
        sources: ['social'],
      });
    }

    // Competitors pay to push this theme: organic should counter-position rather than echo it.
    if (adN >= 2) {
      const id = opportunityOntId('competitive-messaging', `ads:${code}`, win);
      g.ensure(id, 'Opportunity', `Ads push ${label}`, { type: 'competitive-messaging' });
      linkTheme(g, id, code);
      decisions.push({
        id,
        type: 'competitive-messaging',
        subjectId: themeOntId(code),
        title: `Counter paid "${label}" messaging in organic`,
        score: 0.48 + Math.min(adN, 10) * 0.02,
        action: 'produce-or-meta',
        reasons: [`Competitors pay to push "${label}": organic should counter-position`],
        evidence: [{ source: 'ads', summary: `${adN} ads express the "${label}" theme` }],
        themes: [code],
        sources: ['ads'],
      });
    }

    // The same theme in two or more channels (community, competitor content, ads): own the narrative once, across SEO and AEO.
    if ([redN, exaN, adN].filter((n) => n >= 1).length >= 2) {
      const id = opportunityOntId('competitive-messaging', themeOntId(code), win);
      g.ensure(id, 'Opportunity', `Cross-channel demand: ${label}`, { type: 'competitive-messaging' });
      linkTheme(g, id, code);
      decisions.push({
        id,
        type: 'competitive-messaging',
        subjectId: themeOntId(code),
        title: `Own the "${label}" narrative across SEO + AEO`,
        score: 0.5 + Math.min(redN + exaN + adN, 10) * 0.012,
        action: 'optimize-meta+hydrate',
        reasons: [`"${label}" shows up in more than one channel (community, competitor content, ads)`],
        evidence: [
          redN ? { source: 'reddit' as const, summary: `${redN} community hits` } : null,
          adN ? { source: 'ads' as const, summary: `${adN} ad hits` } : null,
          exaN ? { source: 'exa' as const, summary: `${exaN} content hits` } : null,
        ].filter(Boolean) as DecisionEvidence[],
        themes: [code],
        sources: [
          ...(redN ? (['reddit'] as MetricSource[]) : []),
          ...(adN ? (['ads'] as MetricSource[]) : []),
          ...(exaN ? (['exa'] as MetricSource[]) : []),
        ],
      });
    }
  }

  decisions.push(...synthesizeChannelDecisions(g));

  // Keyword-gap decisions from DataForSEO Labs (category-relevant competitor ranks)
  decisions.push(...synthesizeKeywordGaps(g, win, siteId));

  // Boost existing decisions when keyword evidence shares themes
  boostDecisionsWithKeywords(g, decisions);

  // Dedupe by id, keep highest score
  const byId = new Map<string, Decision>();
  for (const d of decisions) {
    const prev = byId.get(d.id);
    if (!prev || d.score > prev.score) byId.set(d.id, d);
  }

  return [...byId.values()].sort((a, b) => b.score - a.score);
}

interface KwAsset {
  id: string;
  keyword: string;
  domain: string;
  role: string;
  searchVolume: number;
  rankGroup: number;
  etv: number;
  cpc: number;
  url: string;
  themes: string[];
}

function collectKeywordAssets(g: GraphBuilder): KwAsset[] {
  const out: KwAsset[] = [];
  for (const o of g.objectsOfType('ContentAsset')) {
    if (o.props.assetKind !== 'ranked_keyword') continue;
    const themes = g
      .linksOfType('expressesTheme')
      .filter((l) => l.from === o.id)
      .map((l) => l.to.replace(/^theme:/, ''));
    out.push({
      id: o.id,
      keyword: o.label || String(o.props.keyword || ''),
      domain: String(o.props.domain || ''),
      role: String(o.props.role || 'competitor'),
      searchVolume: Number(o.props.searchVolume) || 0,
      rankGroup: Number(o.props.rankGroup) || 99,
      etv: Number(o.props.etv) || 0,
      cpc: Number(o.props.cpc) || 0,
      url: String(o.props.url || ''),
      themes,
    });
  }
  return out;
}

export { keywordDedupeKey };

/**
 * Gap score: log-scaled demand × where the competitor sits × whether the
 * intent is one our content can win. The old formula capped at 0.85 for any
 * keyword with ≥5,000/mo and a top-10 competitor, so 60,500/mo tied with
 * 6,600/mo and navigational brand-name queries out-ranked real comparison demand.
 */
export function scoreKeywordGap(k: { searchVolume: number; rankGroup: number }, intent: QueryIntent): number {
  const demand = Math.min(1, Math.log10(Math.max(1, k.searchVolume)) / 5); // 100→0.4 · 1k→0.6 · 10k→0.8 · 100k→1
  const competitorPosition = k.rankGroup <= 3 ? 0.08 : k.rankGroup <= 10 ? 0.12 : k.rankGroup <= 30 ? 0.15 : 0.05;
  const intentBonus =
    intent === 'comparison' ? 0.2 : intent === 'informational' ? 0.14 : intent === 'generic' ? 0.1 : intent === 'transactional' ? 0.06 : 0;
  return Math.round(Math.min(0.95, 0.2 + demand * 0.5 + competitorPosition + intentBonus) * 1000) / 1000;
}

/**
 * Gap score for an intent group: fit decides whether there is a gap at all (a keyword outside
 * every intent group is dropped before this); the group's business value and the demand across
 * its keywords decide how much it matters. Search volume alone no longer ranks a gap.
 */
export function scoreIntentGap(totalVolume: number, bestRank: number, value: IntentEntry['value']): number {
  const demand = Math.min(1, Math.log10(Math.max(1, totalVolume)) / 5);
  const competitorPosition = bestRank <= 3 ? 0.08 : bestRank <= 10 ? 0.12 : bestRank <= 30 ? 0.15 : 0.05;
  // Value scales the rest, so a low-value group cannot outrank a high-value one on volume alone.
  const valueMult = value === 'high' ? 1 : value === 'medium' ? 0.8 : 0.55;
  return Math.round(Math.min(0.95, 0.2 + (demand * 0.55 + competitorPosition) * valueMult) * 1000) / 1000;
}

const intentBrandsFromMaps = siteIntentBrands;

/**
 * Competitor ranks for category keywords with real volume → produce/hydrate gaps.
 * Own ranks with volume → optional scale signal (not a new page).
 */
function synthesizeKeywordGaps(g: GraphBuilder, win: string, siteId: string): Decision[] {
  const kws = collectKeywordAssets(g);
  const decisions: Decision[] = [];
  const brands = intentBrandsFromMaps(siteId);

  // Winnable competitor keywords, one per inflection group, best volume kept.
  const byKey = new Map<string, (typeof kws)[number] & { intent: QueryIntent }>();
  for (const k of kws) {
    if (k.role === 'own') continue;
    if (k.searchVolume < 50 || k.rankGroup > 30) continue;
    const { intent, unwinnable } = classifyQueryIntent(k.keyword, brands);
    if (unwinnable || intent === 'branded') continue;
    const key = keywordDedupeKey(k.keyword);
    const prev = byKey.get(key);
    if (!prev || k.searchVolume > prev.searchVolume) byKey.set(key, { ...k, intent });
  }

  // Skip a keyword group we already rank top 20 for.
  const weOwn = (k: KwAsset) => kws.some((o) => o.role === 'own' && keywordDedupeKey(o.keyword) === keywordDedupeKey(k.keyword) && o.rankGroup <= 20);
  const competitor = [...byKey.values()].filter((k) => !weOwn(k));

  // Fit: each keyword's intent group, from maps/keywords.json (decisions/ledger/keywords.mjs). A keyword
  // outside every group is not about anything we do and is dropped. One decision per intent group,
  // with its keywords as evidence. A keyword not classified yet is listed below the sync threshold.
  const canonical = loadCanonical(siteId);
  const intentById = new Map(canonical.intents.map((i) => [i.id, i]));
  const byIntent = new Map<string, typeof competitor>();
  const unmapped: typeof competitor = [];
  for (const k of competitor) {
    const fit = canonical.keywords.get(keywordDedupeKey(k.keyword));
    // An unsure placement waits for a person (keywords-review.md), like an unplaced keyword.
    if (!fit || (fit.needsReview && !fit.checkedBy)) unmapped.push(k);
    else if (fit.intent && intentById.has(fit.intent)) byIntent.set(fit.intent, [...(byIntent.get(fit.intent) ?? []), k]);
  }
  for (const [intentId, list] of byIntent) {
    list.sort((a, b) => b.searchVolume - a.searchVolume);
    const intent = intentById.get(intentId)!;
    const volume = list.reduce((n, k) => n + k.searchVolume, 0);
    const theme = list[0].themes[0] || defaultThemeCode(g);
    const id = opportunityOntId('keyword-gap', `intent:${intentId}`, win);
    g.ensure(id, 'Opportunity', `Keyword gap: ${intent.label}`, { type: 'keyword-gap', intent: intentId, keywords: list.map((k) => k.keyword) });
    linkTheme(g, id, theme);
    for (const k of list) g.link('supports', k.id, id);
    decisions.push({
      id,
      type: 'keyword-gap',
      subjectId: themeOntId(theme),
      title: `New page for “${intent.label}”: rivals rank for searches we miss`,
      score: scoreIntentGap(volume, Math.min(...list.map((k) => k.rankGroup)), intent.value),
      action: 'produce-or-hydrate',
      reasons: [
        `Search demand: ${list.slice(0, 5).map((k) => `“${k.keyword}” (~${k.searchVolume.toLocaleString()}/mo; ${k.domain} #${k.rankGroup})`).join('; ')}`,
        `These searches fit the “${intent.label}” intent group (${intent.value} value); we do not rank top 20 for them`,
      ],
      evidence: list.slice(0, 5).map((k) => ({
        source: 'dataforseo' as const,
        objectId: k.id,
        summary: `${k.domain} · “${k.keyword}” · vol ${k.searchVolume} · rank ${k.rankGroup}${k.url ? ` · ${k.url}` : ''}`,
      })),
      themes: [...new Set(list.flatMap((k) => k.themes))].slice(0, 5),
      sources: ['dataforseo'],
      kind: 'new_page',
      tactic: 'explainer',
      target: null,
      intent: intentId,
    });
  }
  for (const k of unmapped.sort((a, b) => b.searchVolume - a.searchVolume).slice(0, 10)) {
    const key = keywordDedupeKey(k.keyword);
    const id = opportunityOntId('keyword-gap', `kw:${key}`, win);
    g.ensure(id, 'Opportunity', `Keyword gap: ${k.keyword}`, { type: 'keyword-gap', keyword: k.keyword, competitorDomain: k.domain, intent: k.intent });
    g.link('supports', k.id, id);
    decisions.push({
      id,
      type: 'keyword-gap',
      subjectId: themeOntId(k.themes[0] || defaultThemeCode(g)),
      title: `Keyword gap: “${k.keyword}” (${k.domain} ranks #${k.rankGroup})`,
      // Held below the sync threshold until the keyword is placed in an intent group.
      score: Math.min(0.4, scoreKeywordGap(k, k.intent)),
      action: 'produce-or-hydrate',
      reasons: [
        `${k.domain} ranks ~#${k.rankGroup} for “${k.keyword}” (~${k.searchVolume.toLocaleString()}/mo)`,
        canonical.keywords.get(key)?.needsReview
          ? 'Placed in an intent group without confidence: check it in ontology/maps/keywords-review.md (set checkedBy); until then it is not suggested'
          : 'Not placed in an intent group yet: run `npx tsx decisions/ledger/keywords.mjs --site <site>`; until then it is not suggested',
      ],
      evidence: [{ source: 'dataforseo', objectId: k.id, summary: `${k.domain} · “${k.keyword}” · vol ${k.searchVolume} · rank ${k.rankGroup}` }],
      themes: k.themes.length ? k.themes : [defaultThemeCode(g)],
      sources: ['dataforseo'],
      kind: 'new_page',
      tactic: 'explainer',
      target: null,
    });
  }

  // Own keywords with volume we already rank for — reinforce scale/meta if themed
  const own = kws.filter((k) => k.role === 'own' && k.searchVolume >= 30 && k.rankGroup <= 30);
  for (const k of own.slice(0, 5)) {
    if (!k.themes.length) continue;
    const id = opportunityOntId('keyword-gap', `own:${k.keyword}`, win);
    g.ensure(id, 'Opportunity', `Own keyword foothold: ${k.keyword}`, {
      type: 'keyword-gap',
      keyword: k.keyword,
    });
    for (const t of k.themes) g.link('targets', id, themeOntId(t));
    g.link('supports', k.id, id);
    decisions.push({
      id,
      type: 'keyword-gap',
      subjectId: themeOntId(k.themes[0]),
      title: `Defend/expand “${k.keyword}” (we rank #${k.rankGroup})`,
      score: 0.45 + Math.min(k.searchVolume / 2000, 0.2),
      action: 'optimize-meta+internal-links',
      reasons: [
        `We already rank ~#${k.rankGroup} for “${k.keyword}” (~${k.searchVolume}/mo) — improve snippet + internal links`,
      ],
      evidence: [
        {
          source: 'dataforseo',
          objectId: k.id,
          summary: `us · “${k.keyword}” · vol ${k.searchVolume} · rank ${k.rankGroup}`,
        },
      ],
      themes: k.themes,
      sources: ['dataforseo'],
      // Work on the page that already ranks, not a new page.
      kind: 'page_edit',
      tactic: 'section-expansion',
      target: k.url ? canonPage(canonical, k.url) : null,
    });
  }

  return decisions;
}

/** Attach keyword volume evidence to page/theme decisions that share themes. */
function boostDecisionsWithKeywords(g: GraphBuilder, decisions: Decision[]): void {
  const kws = collectKeywordAssets(g);
  if (!kws.length) return;

  for (const d of decisions) {
    // Don't pollute keyword-gap rows with unrelated high-volume terms
    if (d.type === 'keyword-gap') continue;
    if (!d.themes.length) continue;
    const related = kws
      .filter(
        (k) =>
          k.themes.some((t) => d.themes.includes(t)) &&
          // Prefer non-navigational multi-word queries for corroboration
          k.keyword.trim().includes(' '),
      )
      .sort((a, b) => b.searchVolume - a.searchVolume)
      .slice(0, 2);
    if (!related.length) continue;

    if (!d.sources.includes('dataforseo')) d.sources.push('dataforseo');
    for (const k of related) {
      d.evidence.push({
        source: 'dataforseo',
        objectId: k.id,
        summary: `${k.role === 'own' ? 'us' : k.domain} · “${k.keyword}” · vol ${k.searchVolume} · rank ${k.rankGroup}`,
      });
    }
    // Modest score bump when search demand corroborates
    const bump = Math.min(0.08, related[0].searchVolume / 20000);
    d.score = Math.round(Math.min(1, d.score + bump) * 1000) / 1000;
  }
}

// silence unused import if any
void pageIdFromSlug;
void pageOntId;

function fmtPct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

function fmtRate(p: Proportion): string {
  return `${fmtPct(p.rate)} [${fmtPct(p.low)}–${fmtPct(p.high)}, n=${p.n}]`;
}

/** What grows a channel of each class, as intel-act reads it off the action. */
const CHANNEL_LEVER: Record<string, string> = {
  search: 'SEO: keyword-intel → hydrate → produce, optimize-meta on pages already ranking',
  'ai-assistant': 'AEO: aeo-monitor citation targets → prospect; answer-first content',
  social: 'Organic social: post what the social seed shows competitors winning with',
  referral: 'Referrers: find the linking page and pitch more like it',
  direct: 'Direct: word of mouth and brand; not a content lever',
};

/**
 * Channel decisions from an attribution seed (observation source 'singular': any export that
 * gives new users and conversions per inbound channel): which channels turn new users into
 * conversions better (grow them) or much worse (fix what they land on) than the site does.
 * Judged on conversions per GA4 new user with Wilson intervals, only for channels with
 * MIN_RATE_SAMPLE new users. Reads `metrics.conversions` (or the older `installs`).
 */
function synthesizeChannelDecisions(g: GraphBuilder): Decision[] {
  const rows: Array<{
    id: string;
    channel: string;
    cls: string;
    newUsers: number;
    conversions: number;
    registrations: number | null;
    obsId: string;
    windowId: string;
  }> = [];
  for (const c of g.objectsOfType('Channel')) {
    // Crawlers filed under a search engine or referrer are not an audience: judging
    // them, or letting their new users into the site rate, would mislead both.
    if (c.props.botLike === true) continue;
    for (const l of g.linksOfType('about')) {
      if (l.to !== c.id) continue;
      const obs = g.get(l.from);
      if (!obs || obs.props.source !== 'singular') continue;
      const m = (obs.props.metrics || {}) as Record<string, number | null>;
      if (m.newUsers == null) continue; // run had no GA4: no denominator
      rows.push({
        id: c.id,
        channel: String(c.props.channel),
        cls: String(c.props.class),
        newUsers: m.newUsers,
        conversions: m.conversions ?? m.installs ?? 0,
        registrations: m.registrations ?? null,
        obsId: obs.id,
        windowId: String(obs.props.windowId),
      });
    }
  }
  if (!rows.length) return [];

  const site = proportion(
    rows.reduce((s, r) => s + Math.min(r.conversions, r.newUsers), 0),
    rows.reduce((s, r) => s + r.newUsers, 0),
  );
  const out: Decision[] = [];
  for (const r of rows) {
    if (r.newUsers < MIN_RATE_SAMPLE || !site.reliable) continue;
    const p = proportion(Math.min(r.conversions, r.newUsers), r.newUsers);
    const regs = r.registrations == null ? 'registrations maturing' : `${r.registrations} registered`;
    const evidence: DecisionEvidence[] = [
      {
        source: 'singular',
        objectId: r.obsId,
        summary: `${r.newUsers} new users → ${r.conversions} conversions (${fmtRate(p)}) · ${regs} · site ${fmtPct(site.rate)}`,
      },
    ];
    let type: OpportunityType | null = null;
    let score = 0;
    let title = '';
    let action = '';
    const reasons: string[] = [];
    if (p.low > site.rate) {
      type = 'channel-yield';
      score = 0.55 + Math.min((r.registrations ?? r.conversions) / 20, 1) * 0.25 + Math.min(r.newUsers / 500, 1) * 0.15;
      title = `Grow ${r.channel}: conversions at ${fmtPct(p.rate)} vs site ${fmtPct(site.rate)}`;
      action = `grow-channel:${r.cls}`;
      reasons.push(`Conversions per new user clear the site's (${fmtRate(p)})`, CHANNEL_LEVER[r.cls] ?? CHANNEL_LEVER.referral);
    } else if (site.rate > 0 && p.high < site.rate / 2) {
      type = 'conversion-gap';
      score = 0.45 + Math.min(r.newUsers / 500, 1) * 0.3;
      title = `${r.channel} visitors don't convert: ${fmtPct(p.rate)} vs site ${fmtPct(site.rate)}`;
      action = 'cta-placement';
      reasons.push(`${r.newUsers} new users, ${r.conversions} conversions: check what this channel lands on`);
    }
    if (!type) continue;
    const id = opportunityOntId(type, r.id, r.windowId);
    g.ensure(id, 'Opportunity', title, { type, score, channel: r.channel, action });
    g.link('targets', id, r.id);
    g.link('supports', r.obsId, id);
    out.push({
      id,
      type,
      subjectId: r.id,
      title,
      score: Math.round(Math.min(1, score) * 1000) / 1000,
      action,
      reasons,
      evidence,
      themes: [],
      sources: ['singular', 'ga4'],
    });
  }
  return out;
}
