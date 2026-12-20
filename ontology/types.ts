/**
 * Intelligence ontology — plain-data objects + typed links.
 * Derived only; humans edit maps + seed snapshots.
 */

import type { OntId } from './ids.js';

export type ObjectType =
  | 'Site'
  | 'Brand'
  | 'Page'
  | 'Cluster'
  | 'Intent'
  | 'Theme'
  | 'ContentAsset'
  | 'Observation'
  | 'Opportunity'
  | 'Facet'
  /** An inbound channel as the attribution seed names it (`pcn`): google, direct, chatgpt.com … */
  | 'Channel';

export type LinkType =
  | 'childOf'
  | 'ownedBy'
  | 'aboutBrand'
  | 'expressesTheme'
  | 'ranksFor'
  | 'surfacesAs'
  | 'landsOn'
  | 'about'
  | 'supports'
  | 'targets'
  | 'hasFacet'
  | 'candidateMatch';

export type OpportunityType =
  | 'snippet-gap'
  | 'content-gap'
  | 'scale'
  | 'ctr-waste'
  | 'white-space-angle'
  | 'community-pain'
  | 'competitive-messaging'
  | 'keyword-gap'
  | 'aeo-gap'
  /** Visits that do not convert: a page (or channel) with sessions and few conversion events. */
  | 'conversion-gap'
  /** A channel whose visitors convert at a rate that clears the site's: grow it. */
  | 'channel-yield'
  /** Local business: name, address or phone that differ between pages, missing local data, or absent from the map pack. */
  | 'local-gap'
  /** Online store: product pages without the product data shopping results and AI answers read, or absent from product results. */
  | 'product-gap'
  | 'thin';

export type MetricSource =
  | 'gsc'
  | 'ga4'
  | 'reddit'
  | 'exa'
  /** Competitor organic social posts. */
  | 'social'
  /** Competitor ads. */
  | 'ads'
  | 'dataforseo'
  | 'aeo'
  /** An attribution export: all-channel sessions, new users and conversions per page or channel. */
  | 'singular'
  /** A storefront or marketplace listing's own metrics (taps, views). */
  | 'app-store'
  | 'map'
  /** The site's own pages, read directly (local NAP, product markup). */
  | 'site'
  /** Search results: the map pack, shopping results. */
  | 'serp'
  | 'derived';

export interface OntObject {
  id: OntId;
  type: ObjectType;
  label?: string;
  props: Record<string, unknown>;
}

export interface OntLink {
  type: LinkType;
  from: OntId;
  to: OntId;
  props?: Record<string, unknown>;
}

export interface OntGraph {
  schemaVersion: number;
  siteId: string;
  builtAt: string;
  windowId: string | null;
  objects: OntObject[];
  links: OntLink[];
}

export interface DecisionEvidence {
  source: MetricSource;
  objectId?: OntId;
  summary: string;
}

/**
 * What drove a piece of work: what AI answers show (aeo), search and site data alone (seo: Search
 * Console, GA4, keyword data, listings, competitor intel), or both together (aeo+seo).
 */
export type Driver = 'aeo' | 'seo' | 'aeo+seo';

export const DRIVER_LABEL: Record<Driver, string> = { aeo: 'AEO', seo: 'SEO', 'aeo+seo': 'AEO + SEO' };

/** AEO when every source is an AI answer, SEO when none is, AEO + SEO when the work rests on both. */
export function driverOf(sources: readonly string[]): Driver {
  const ai = sources.includes('aeo');
  return ai && sources.some((s) => s !== 'aeo') ? 'aeo+seo' : ai ? 'aeo' : 'seo';
}

export interface Decision {
  id: OntId;
  type: OpportunityType;
  /** Primary subject (usually a Page or Theme) */
  subjectId: OntId;
  title: string;
  score: number;
  action: string;
  reasons: string[];
  evidence: DecisionEvidence[];
  themes: string[];
  sources: MetricSource[];
  /** The ledger's vocabulary for this work (decisions/ledger: kind and tactic). */
  kind?: string;
  tactic?: string;
  /** Canonical page the work targets, when there is one. */
  target?: string | null;
  /** Canonical prompt ids (ontology/maps/prompts.json) the work should move. */
  promptIds?: string[];
  /** What the work is about (canonical.subjectOf): with the tactic, it names the same work across runs. */
  subject?: string;
  /** Intent group (ontology/maps/intents.json) the work serves, when known. */
  intent?: string;
  /**
   * Kept but not acted on, with the reason: a site rule holds it back (a page that would name a rival,
   * see SiteConfig.neverName). checkAgainstLedger lists it under suppressed; it never becomes a suggestion.
   */
  held?: string;
  /** What the ledger already knows about this work. fold = add this as evidence to that action, not a new one. */
  ledger?: { actionId: string; status: string; outcome: string | null; note: string; fold?: boolean };
  /** What drove it (driverOf its sources), set once the sources are final. */
  driver?: Driver;
  /** The tactic's measured record, when it changed the score. */
  trackRecord?: { worked: number; measured: number; factor: number };
}

export interface IntelligenceReport {
  siteId: string;
  generatedAt: string;
  windowId: string | null;
  schemaVersion: number;
  graphStats: {
    objects: number;
    links: number;
    byType: Record<string, number>;
  };
  decisions: Decision[];
  invariantErrors: string[];
  invariantWarnings: string[];
  seedsLoaded: string[];
  /** Decisions held back because the ledger shows the work is tracked, waiting on a result, or failed. */
  suppressed?: Array<{ decision: Decision; reason: string }>;
}
