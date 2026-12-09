/**
 * Turning per-page GA4 numbers into the findings worth acting on.
 *
 * The raw tables are large and mostly unremarkable; the value is in a handful
 * of patterns that repeat every time this is run — a dominant page nobody
 * reads, high-attention pages with no conversion path, conversions
 * concentrated in one or two pieces of content, and a device converting far
 * below its engagement. Detecting those in code means the report says the same
 * true thing every month instead of whatever the reader notices.
 */

import { proportion, separable, formatRate, MIN_RATE_SAMPLE, type Proportion } from '../shared/seo/proportion.js';

export interface PageStat {
  path: string;
  /** Page-scoped: views anywhere in a session */
  views: number;
  users: number;
  /** Engaged seconds per view */
  secPerView: number;
  /** Session-scoped: sessions that STARTED here */
  sessions: number;
  engRate: number;
  bounceRate: number;
  convRate: number;
  keys: number;
  isBlog: boolean;
}

export interface DeviceStat {
  device: string;
  sessions: number;
  engRate: number;
  convRate: number;
  avgSessionSec: number;
}

export interface Finding {
  id: string;
  /** One sentence, numbers first. */
  headline: string;
  /** The evidence, so a reader can check it. */
  evidence: string;
  confidence: 'high' | 'medium' | 'low';
  /** Sample size the finding rests on. */
  n: number;
}

export interface Recommendation {
  action: string;
  why: string;
  confidence: 'high' | 'medium' | 'low';
  n: number;
  /** Finding ids this follows from. */
  from: string[];
}

const pct = (n: number) => `${(n * 100).toFixed(0)}%`;

function confidenceFor(n: number): 'high' | 'medium' | 'low' {
  if (n >= 100) return 'high';
  if (n >= MIN_RATE_SAMPLE) return 'medium';
  return 'low';
}

/** Site-wide conversion rate across pages that were entered at least once. */
export function siteConversion(pages: PageStat[]): Proportion {
  const sessions = pages.reduce((s, p) => s + p.sessions, 0);
  const converting = pages.reduce((s, p) => s + p.convRate * p.sessions, 0);
  return proportion(Math.round(converting), sessions);
}

/**
 * Pages holding attention and converting nobody. High engaged time is the
 * signal that the content works; a zero conversion rate then points at a
 * missing call to action rather than a content problem.
 */
export function attentionWithoutAction(pages: PageStat[], opts: { minSessions?: number } = {}): PageStat[] {
  const minSessions = opts.minSessions ?? 5;
  const withTime = pages.filter((p) => p.views > 0 && p.secPerView > 0);
  if (withTime.length === 0) return [];
  const sorted = [...withTime].map((p) => p.secPerView).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  return pages
    .filter((p) => p.sessions >= minSessions && p.secPerView > median * 1.5 && p.keys === 0)
    .sort((a, b) => b.sessions - a.sessions);
}

/** How concentrated conversions are — "two pages produce 83% of them". */
export function conversionConcentration(pages: PageStat[], top = 2): { share: number; top: PageStat[]; totalKeys: number } {
  const ranked = [...pages].filter((p) => p.keys > 0).sort((a, b) => b.keys - a.keys);
  const totalKeys = ranked.reduce((s, p) => s + p.keys, 0);
  const head = ranked.slice(0, top);
  const share = totalKeys > 0 ? head.reduce((s, p) => s + p.keys, 0) / totalKeys : 0;
  return { share, top: head, totalKeys };
}

/** Pages converting materially better than the site, with enough sessions to say so. */
export function overperformers(pages: PageStat[], site: Proportion): Array<{ page: PageStat; prop: Proportion }> {
  return pages
    .filter((p) => p.sessions >= 5 && p.convRate > site.rate * 2)
    .map((p) => ({ page: p, prop: proportion(Math.round(p.convRate * p.sessions), p.sessions) }))
    .sort((a, b) => b.page.sessions - a.page.sessions);
}

export function buildFindings(input: {
  pages: PageStat[];
  devices: DeviceStat[];
  scrollByPath: Map<string, number>;
}): Finding[] {
  const { pages, devices, scrollByPath } = input;
  const findings: Finding[] = [];
  const totalViews = pages.reduce((s, p) => s + p.views, 0);
  const site = siteConversion(pages);

  // 1. A page that dominates traffic but not attention.
  const top = [...pages].sort((a, b) => b.views - a.views)[0];
  if (top && totalViews > 0) {
    const share = top.views / totalViews;
    const others = pages.filter((p) => p.path !== top.path && p.views >= 20 && p.secPerView > 0);
    const medianOther = others.length
      ? [...others].map((p) => p.secPerView).sort((a, b) => a - b)[Math.floor(others.length / 2)]
      : 0;
    if (share > 0.4 && medianOther > 0 && top.secPerView < medianOther) {
      const deep = scrollByPath.get(top.path) ?? 0;
      const deepRate = top.sessions > 0 ? deep / top.sessions : 0;
      findings.push({
        id: 'dominant-page-shallow',
        headline: `${top.path} carries ${pct(share)} of pageviews and gets ${top.secPerView.toFixed(0)}s of engaged time per view — below the ${medianOther.toFixed(0)}s median of every other page.`,
        evidence: `${top.views} views · ${top.sessions} entry sessions · ${pct(top.bounceRate)} bounce${deep > 0 ? ` · ${pct(deepRate)} reach the bottom (${deep} deep scrolls)` : ''}.`,
        confidence: confidenceFor(top.sessions),
        n: top.sessions,
      });
    }
  }

  // 2. Attention with no conversion path.
  const stuck = attentionWithoutAction(pages);
  if (stuck.length > 0) {
    findings.push({
      id: 'attention-without-action',
      headline: `${stuck.length} high-attention page(s) convert at exactly zero: ${stuck.slice(0, 3).map((p) => `${p.path} (${p.secPerView.toFixed(0)}s/view)`).join(', ')}.`,
      evidence: stuck
        .slice(0, 5)
        .map((p) => `${p.path}: ${p.sessions} entry sessions, ${p.secPerView.toFixed(0)}s/view, ${pct(p.engRate)} engaged, 0 key events`)
        .join(' · '),
      confidence: confidenceFor(Math.max(...stuck.map((p) => p.sessions))),
      n: Math.max(...stuck.map((p) => p.sessions)),
    });
  }

  // 3. Conversion concentration inside the blog.
  const blog = pages.filter((p) => p.isBlog);
  if (blog.length > 3) {
    const { share, top: head, totalKeys } = conversionConcentration(blog, 2);
    if (share >= 0.6 && totalKeys > 0) {
      findings.push({
        id: 'conversion-concentration',
        headline: `${head.length} blog post(s) produce ${pct(share)} of all blog conversions (${head.reduce((s, p) => s + p.keys, 0)} of ${totalKeys} key events) across ${blog.length} posts with traffic.`,
        evidence: head.map((p) => `${p.path}: ${p.keys} key events, ${pct(p.convRate)} conversion, ${p.sessions} entry sessions`).join(' · '),
        confidence: confidenceFor(head.reduce((s, p) => s + p.sessions, 0)),
        n: head.reduce((s, p) => s + p.sessions, 0),
      });
    }
  }

  // 4. Narrow pages beating the site rate.
  const over = overperformers(pages, site);
  if (over.length > 0 && site.n >= MIN_RATE_SAMPLE) {
    const solid = over.filter((o) => o.prop.n >= MIN_RATE_SAMPLE);
    findings.push({
      id: 'narrow-pages-convert',
      headline: `${over.length} page(s) convert at more than twice the site rate of ${pct(site.rate)}: ${over.slice(0, 3).map((o) => `${o.page.path} ${pct(o.page.convRate)}`).join(', ')}.`,
      evidence: over
        .slice(0, 6)
        .map((o) => `${o.page.path}: ${formatRate(o.prop)}`)
        .join(' · '),
      confidence: solid.length > 0 ? 'medium' : 'low',
      n: Math.max(...over.map((o) => o.prop.n)),
    });
  }

  // 5. A device converting below its engagement.
  const byDevice = [...devices].sort((a, b) => b.sessions - a.sessions);
  const best = byDevice[0];
  const laggard = byDevice.slice(1).find((d) => d.sessions >= MIN_RATE_SAMPLE && d.convRate < best.convRate * 0.7 && d.engRate >= best.engRate * 0.9);
  if (best && laggard) {
    const a = proportion(Math.round(best.convRate * best.sessions), best.sessions);
    const b = proportion(Math.round(laggard.convRate * laggard.sessions), laggard.sessions);
    findings.push({
      id: 'device-gap',
      headline: `${laggard.device} engages like ${best.device} (${pct(laggard.engRate)} vs ${pct(best.engRate)}) but converts at ${pct(laggard.convRate)} against ${pct(best.convRate)}.`,
      evidence: `${laggard.device} ${formatRate(b)} vs ${best.device} ${formatRate(a)} — intervals ${separable(a, b) ? 'do not overlap, so the gap is real' : 'overlap, so treat as directional'}.`,
      confidence: separable(a, b) ? confidenceFor(laggard.sessions) : 'low',
      n: laggard.sessions,
    });
  }

  return findings;
}

/**
 * Recommendations follow from findings by rule, so the same evidence always
 * produces the same advice. Judgment still belongs to the person reading it —
 * these are the starting set, not the final word.
 */
export function buildRecommendations(findings: Finding[], pages: PageStat[]): Recommendation[] {
  const has = (id: string) => findings.find((f) => f.id === id);
  const recs: Recommendation[] = [];

  const stuck = has('attention-without-action');
  if (stuck) {
    const target = attentionWithoutAction(pages)[0];
    recs.push({
      action: `Add a conversion path to ${target?.path ?? 'the high-attention pages'}`,
      why: `It holds attention longer than almost anything else on the site and has no way to act. ${stuck.evidence.split(' · ')[0]}.`,
      confidence: stuck.confidence,
      n: stuck.n,
      from: ['attention-without-action'],
    });
  }

  const device = has('device-gap');
  if (device) {
    recs.push({
      action: 'Give the under-converting device its own call to action',
      why: `${device.headline} Sending it the same action as the best-converting device is the likeliest cause.`,
      confidence: device.confidence,
      n: device.n,
      from: ['device-gap'],
    });
  }

  const shallow = has('dominant-page-shallow');
  if (shallow) {
    recs.push({
      action: 'Move what matters above the fold on the dominant page, or shorten it',
      why: `${shallow.headline} Anything below the fold is reaching a small minority.`,
      confidence: shallow.confidence,
      n: shallow.n,
      from: ['dominant-page-shallow'],
    });
  }

  const conc = has('conversion-concentration');
  if (conc) {
    recs.push({
      action: 'Port the winning post\'s call-to-action pattern to the rest',
      why: `${conc.headline} Understand what the winners do differently before commissioning more content.`,
      confidence: conc.confidence,
      n: conc.n,
      from: ['conversion-concentration'],
    });
  }

  const narrow = has('narrow-pages-convert');
  if (narrow) {
    recs.push({
      action: 'Build more narrow, single-purpose pages',
      why: `${narrow.headline}`,
      confidence: narrow.confidence,
      n: narrow.n,
      from: ['narrow-pages-convert'],
    });
  }

  const rank = { high: 0, medium: 1, low: 2 } as const;
  return recs.sort((a, b) => rank[a.confidence] - rank[b.confidence]);
}
