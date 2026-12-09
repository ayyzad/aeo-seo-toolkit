/**
 * Singular funnel snapshot → outcome observations on Pages and Channels. OPTIONAL connector.
 *
 * Writes the vendor-neutral names the decision rules read (decisions/rules/seo.ts), so the rules do not
 * care that Singular supplied them:
 *   Page observation    metrics.allChannelSessions, metrics.conversions; props.conversionsReliable
 *   Channel observation metrics.newUsers, metrics.conversions (= installs), metrics.registrations;
 *                       Channel props.class, props.channel, props.botLike
 * Another attribution vendor only has to write the same names; see docs/sources/conversion-connectors.md.
 *
 * Every other seed measures the path to the site (impressions, CTR, rank, engagement); this one carries
 * what a visit turned into: store taps (the GA4 key event) per landing page and new users → installs →
 * registrations per inbound channel, so decisions can be ranked by what a page or channel produces.
 *
 * Two guards:
 *   1. A key event can read ~0 for a stretch (a tag or URL rule broke, then was rebuilt). A snapshot whose
 *      window starts before `conversionsReliableFrom` (analytics.attribution.conversionsReliableFrom)
 *      carries conversions that are an artefact: the page observations are still written (sessions are
 *      fine) but flagged `conversionsReliable: false`, and the rules ignore their conversions.
 *   2. A `failed` run is not ingested at all. `latest.json` is only promoted on complete runs, so this
 *      is belt and braces for a hand-copied file.
 *
 * The snapshot is read structurally (only the fields used here), so ontology/ does not import intelligence/.
 */

import { channelOntId, observationOntId, pageOntId, pageIdFromSlug } from '../ids.js';
import { AI_ASSISTANT_SOURCE_RE } from '../../shared/lib/ga4.js';
import type { GraphBuilder } from '../graph.js';

interface Rate {
  k: number;
  n: number;
  rate: number;
  low: number;
  high: number;
  reliable: boolean;
}

export interface SingularSeed {
  health: 'ok' | 'degraded' | 'failed';
  /** The GA4 key event the page `storeTaps` count (site.analytics.primaryKeyEvent). */
  keyEvent: string;
  /** First day the key event can be trusted; a window starting earlier is flagged unreliable. Unset = always. */
  conversionsReliableFrom?: string | null;
  /** Landing paths that are not content (tracked redirects, referral-code pages). Default: DEFAULT_SKIP_LANDING_PREFIXES. */
  skipLandingPrefixes?: string[];
  manifest: { window: { start: string; end: string } };
  funnel: {
    rows: Array<{
      channel: string;
      newUsers: number | null;
      storeTaps: number | null;
      clicks: number;
      installs: number;
      registrations: number | null;
      userToInstall: Rate | null;
    }>;
    totals: {
      newUsers: number | null;
      storeTaps: number | null;
      clicks: number;
      installs: number;
      registrations: number | null;
    };
  };
  landingPages: Array<{ path: string; sessions: number; storeTaps: number; tapRate: Rate }>;
  /** Sessions by session source (absent in older snapshots). */
  sessionSources?: Array<{
    channel: string;
    sessions: number;
    engagedSessions: number;
    storeTaps: number;
    referralCodes: string[];
    flags: string[];
  }> | null;
}

/** `app-store` channels come from the App Store Connect seed (ingest/app-store.ts), never from the attribution export. */
export type ChannelClass = 'search' | 'ai-assistant' | 'social' | 'direct' | 'referral' | 'app-store';

/** GA4's assistant-source pattern, so a new assistant is picked up in one place. */
const AI_RE = new RegExp(AI_ASSISTANT_SOURCE_RE, 'i');
const SEARCH_RE = /^(google|bing|duckduckgo|yahoo|ecosia|brave|baidu|yandex|startpage|qwant)(\.|$)/i;
const SOCIAL_RE =
  /^(facebook|instagram|x|twitter|t\.co|reddit|tiktok|youtube|linkedin|pinterest|threads|snapchat|discord|telegram|whatsapp)(\.|$)/i;

/** Attribution channel name (Singular `pcn`) → the organic lever that grows it. */
export function channelClass(channel: string): ChannelClass {
  const c = channel.trim().toLowerCase();
  if (c === 'direct' || c === '(direct)') return 'direct';
  if (AI_RE.test(c)) return 'ai-assistant';
  if (SEARCH_RE.test(c)) return 'search';
  if (SOCIAL_RE.test(c)) return 'social';
  return 'referral';
}

/** Tracked redirects and referral-code landing pages are plumbing, not content we can act on. */
export const DEFAULT_SKIP_LANDING_PREFIXES = ['/refer/', '/go'];

/**
 * Landing path → the Page id the SEO seed uses, or '' to skip. Blog posts resolve to their slug (so
 * conversions land on the same Page node as GSC/GA4); other site pages keep their path; skipped
 * prefixes and GA4's `(not set)` are not content we can act on.
 */
export function landingPageId(path: string, skipPrefixes: string[] = DEFAULT_SKIP_LANDING_PREFIXES): string {
  const p = path.trim().toLowerCase();
  if (!p.startsWith('/')) return '';
  if (p === '/') return 'home';
  if (skipPrefixes.some((x) => p.startsWith(x.toLowerCase()))) return '';
  return pageIdFromSlug(p);
}

/** False when the window starts before the date the key event was known to work. */
export function conversionsReliable(snap: Pick<SingularSeed, 'manifest' | 'conversionsReliableFrom'>): boolean {
  return !snap.conversionsReliableFrom || snap.manifest.window.start >= snap.conversionsReliableFrom;
}

export function ingestSingularSnapshot(g: GraphBuilder, siteId: string, snap: SingularSeed): void {
  if (snap.health === 'failed') return;
  const { start, end } = snap.manifest.window;
  const windowId = `${start}_${end}`;
  const reliable = conversionsReliable(snap);

  for (const lp of snap.landingPages ?? []) {
    const slug = landingPageId(lp.path, snap.skipLandingPrefixes);
    if (!slug) continue;
    const pid = pageOntId(siteId, slug);
    g.ensure(pid, 'Page', slug, { pageId: slug, path: lp.path });
    const oid = observationOntId('singular', windowId, pid);
    g.ensure(oid, 'Observation', `Conversions ${slug}`, {
      source: 'singular',
      windowId,
      keyEvent: snap.keyEvent,
      conversionsReliable: reliable,
      metrics: {
        // All channels, not just organic search: the SEO seed's `sessions` is organic-only.
        allChannelSessions: lp.sessions,
        conversions: lp.storeTaps,
      },
    });
    g.link('about', oid, pid);
  }

  // One Channel per name across both views: the funnel (first-user source → installs)
  // and session sources (every visit). A channel can be in only one: patreon.com
  // sends sessions to a referral link but no first-touch new users.
  const funnel = new Map(snap.funnel.rows.map((r) => [r.channel, r]));
  const sessions = new Map((snap.sessionSources ?? []).map((r) => [r.channel, r]));
  for (const channel of new Set([...funnel.keys(), ...sessions.keys()])) {
    const row = funnel.get(channel);
    const ses = sessions.get(channel);
    const cid = channelOntId(channel);
    g.ensure(cid, 'Channel', channel, {
      channel,
      class: channelClass(channel),
      // Bot-like: sessions with no engagement at all. Never judged as a channel.
      botLike: ses?.flags.includes('bot-like') ?? false,
      referralCodes: ses?.referralCodes ?? [],
    });
    g.link('childOf', cid, `site:${siteId}`);
    const oid = observationOntId('singular', windowId, cid);
    g.ensure(oid, 'Observation', `Funnel ${channel}`, {
      source: 'singular',
      windowId,
      metrics: {
        newUsers: row ? row.newUsers : null,
        linkClicks: row?.clicks ?? 0,
        conversions: row?.installs ?? 0,
        installs: row?.installs ?? 0,
        registrations: row ? row.registrations : null,
        sessions: ses?.sessions ?? null,
        engagedSessions: ses?.engagedSessions ?? null,
      },
    });
    g.link('about', oid, cid);
  }
}
