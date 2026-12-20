import type { StageContext } from '../pipeline/types.js';

export interface ContentTypeConfig {
  name: string;
  wordCount: { min: number; max: number };
  briefInstructions?: string;
  articleInstructions?: string;
  /** Extra fields expected in queue entries for this type (e.g. 'topics', 'brands'). */
  queueFields?: string[];
}

export interface SanityConfig {
  projectId: string;
  dataset: string;
  apiToken: string;
}

/**
 * Where published content goes and where the optimizers read it back from.
 *  - markdown: one `.md` file per post (YAML frontmatter + markdown body) under `dir`
 *    (relative to the site folder, default `content`). No CMS, no keys.
 *  - sanity:   a Sanity dataset. Posts are `post` documents (see packages/sanity-schema).
 * Everything that touches posts goes through `getContentStore(site)`; nothing else
 * should read `site.output` directly.
 */
export type OutputConfig =
  | { kind: 'markdown'; dir?: string }
  | ({ kind: 'sanity' } & SanityConfig);

/**
 * Where the intelligence commands should look for this site, and what they
 * should treat as "ours". Env-backed fields are getters on each site config so
 * importing a config never throws; '' means "not configured".
 *
 * Commands read this block (not the global GSC_SITE_URL / GA4_PROPERTY_ID)
 * so `--site my-site` hits that site's properties.
 */
export interface AnalyticsConfig {
  /** GSC property, e.g. 'sc-domain:example.com'. */
  gscSiteUrl: string;
  /** GA4 numeric property id, as a string. */
  ga4PropertyId: string;
  /** GA4 event name the site counts as its conversion. */
  primaryKeyEvent: string;
  /**
   * Countries with a storefront (where the site can convert), in the form GSC
   * reports them: lowercase ISO 3166-1 alpha-3 ('usa', 'can'). health.ts
   * compares these against the GSC `country` dimension, so keep that format.
   */
  storeCountries: string[];
  /** Lowercase brand spellings; a query containing any of them is branded. */
  brandTerms: string[];
  /**
   * Named GA4 events on /blog/ that say whether content is being used
   * (FAQ expands, copy-to-clipboard, …) rather than converting. Empty is fine
   * when the site has no content-engagement instrumentation yet.
   */
  engagementEvents: string[];
  /**
   * How health labels the storeCountries split. `app-store`: those countries can install
   * the app, the rest can only read. `market` (default): those are the markets you sell in.
   */
  storefrontKind?: 'app-store' | 'market';
  /**
   * OPTIONAL attribution connectors (docs/sources/conversion-connectors.md). Nothing here is needed for
   * the conversion-gap rule: GA4 supplies conversions from `primaryKeyEvent` alone. Set this when you
   * connect Singular (website -> install funnel) so its cohorts and dates are read from config, not code.
   */
  attribution?: AttributionConfig;
  /** OPTIONAL App Store Connect app (store analytics connector). The API key itself is ASC_* in .env. */
  appStore?: { appId: string };
}

export interface AttributionCohortEvent {
  /** Short key; the event with key `registration` is the new-user event. */
  key: string;
  /** Singular's opaque cohort metric id (Singular -> Events). */
  id: string;
  label: string;
  /** `users`: sent once per user (a share of installs). `events`: sent on every occurrence (per install). */
  unit: 'users' | 'events';
  /** Who sends it, for the report footnote. */
  sender?: string;
}

export interface AttributionConfig {
  /** The app's name in Singular (the `app` dimension) when it differs from the site's displayName. */
  singularAppName?: string;
  /** Cohort events for the activation table, in funnel order. Empty/unset: the funnel runs without activation. */
  events?: AttributionCohortEvent[];
  /** Singular's "Retained Users" cohort metric id; enables the retention table. */
  retainedUsersId?: string;
  /** The website Singular link went live; earlier days are clamped away. */
  websiteLinkLiveFrom?: string;
  /** First day channel attribution ran server-side; earlier days undercount clicks. */
  serverAttributionFrom?: string;
  /** App release that shipped the Singular SDK; installs after it include existing users updating. */
  sdkLiveFrom?: string;
  /** First day once-per-user events were recorded. */
  eventsTrackedFrom?: string;
  /** First day the primary key event can be trusted; a window before it is ignored by the rules. */
  conversionsReliableFrom?: string;
  /** Landing-path prefixes that are plumbing, not pages (tracked redirects, referral-code pages). */
  skipLandingPrefixes?: string[];
}

export type PublishFunction = (ctx: StageContext) => Promise<void>;

export interface SiteConfig {
  id: string;
  displayName: string;
  domain: string;
  about: string;
  contentTypes: ContentTypeConfig[];
  output: OutputConfig;
  analytics: AnalyticsConfig;
  /**
   * When false, produce skips aeo-monitor + hydrate, and `aeo-monitor --site`
   * exits without scanning. Organic/blog commands still run.
   */
  aeoEnabled: boolean;
  /**
   * Folder (relative to the site folder) where drafts are written for a human to
   * review and rewrite before they publish. Default `drafts`.
   */
  draftsDir?: string;
  /**
   * Company and product names the blog must never write: not in a title,
   * excerpt, body or FAQ. The brief, article and FAQ prompts forbid them, the
   * FAQ stage drops any pair that slips one in, and the rewrite stage refuses a
   * body that names one. Matched as whole words, ignoring case. When set, the
   * site's brand registry's competitors are added (blog/lib/never-name-list.ts).
   */
  neverName?: string[];
  /** Registry competitors the blog may still name (e.g. marketplaces or retailers you sell through). */
  mayName?: string[];
  /** Product-specific phrases used by the heuristic AEO accuracy scorer. */
  aeoAccuracy?: { positiveSignals: string[]; negativeSignals: string[] };
  defaultAuthor?: string;
  /**
   * Override how an article is published. Leave unset to use the built-in publisher for
   * `output.kind` (see shared/content/publish.ts).
   */
  publish?: PublishFunction;
  /**
   * What kind of business this is (docs/business-types.md). It switches on the optional sources that fit:
   * `local` adds local-presence (name, address and phone on your pages; the map pack), `store` adds
   * store-presence (schema.org Product data on product pages; shopping results). `app` is a website with an
   * app; its App Store and Singular connectors still run only when their keys are set. Default `website`.
   */
  siteType?: SiteType;
  /** Local businesses: the details every page and listing should show the same way. */
  local?: LocalConfig;
  /** Online stores: which product pages to check and which shopping questions to track. */
  store?: StoreConfig;
}

export type SiteType = 'website' | 'app' | 'local' | 'store';

export interface LocalConfig {
  /** The business name as listings show it; default: displayName. */
  name?: string;
  /** Street address, one line, as the business writes it ("12 Harbour St, Suite 4"). */
  address: string;
  city: string;
  region?: string;
  postalCode?: string;
  /** Phone number in any format; compared on its digits. */
  phone: string;
  /** Searches whose map results should show the business ("espresso repair near me", "coffee shop in Leith"). */
  mapsQueries?: string[];
  /** Two-letter country the map results are ranked for (and limited to); default US ranking. */
  country?: string;
  /** Pages expected to carry the address and phone (paths or URLs); default: the home page plus pages.json entries whose path mentions contact, about, location or visit. */
  napPages?: string[];
}

export interface StoreConfig {
  /** Product pages to check (paths or URLs); default: pages.json entries whose path has /product or /products/. */
  productPages?: string[];
  /** Shopping searches whose product results should show the store ("compact espresso machine under 500"). */
  shoppingQueries?: string[];
  /** Two-letter country for shopping results; default US. */
  country?: string;
}
