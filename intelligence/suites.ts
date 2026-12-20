/**
 * Intelligence suite membership — one source of truth for which seed/report
 * producers run in `free`, `search`, `market`, and `full-suite`.
 *
 * Classification is taken from each command's imports and header, not guessed:
 *
 *   free       Google (GSC / GA4 / URL Inspection) + content-store reads + local
 *              files. Default cheap pass. No paid Firecrawl
 *              calls, and no LLM calls. Optional connectors (Singular,
 *              App Store Connect) sit here too but are SKIPPED unless their env
 *              keys are set (`requiresEnv`).
 *   search     free + search paid APIs only (`keyword-intel`, `ranks`,
 *              `serp-check`). Cadence intent: 1–2× week. Does not run
 *              `prospect` — that needs a prior full AEO scan and lives in
 *              full-suite after `aeo-monitor`.
 *   market     search + community/competitor paid tools (`reddit`,
 *              `competitor-content`, `ads-intel`, `social`). Still no Anthropic / OpenAI / Gemini AEO
 *              scans, and no Claude optimize/hydrate/page-meta writing.
 *   full-suite market + AEO monitor, hydrate (queues, never publish), Claude
 *              `page-meta`, `optimize-content --dry-run`, `optimize-meta --dry-run`,
 *              `prospect --backlinks`, and `site-recs` without `--skip-agentic`.
 *
 * `free-plus` is a deprecated alias of `market` (the old “all paid APIs except
 * LLM/AEO” blob). `prospect` used to sit in that blob; it now runs in
 * full-suite after `aeo-monitor` so a missing AEO history is not a weekly
 * search-suite headline.
 *
 * `npm run intelligence` stays synthesis-only. Suites run producers, then that
 * same synthesis so `sites/{site}/ontology/derived/` is rebuilt from whatever
 * seeds landed.
 *
 * Never auto-run: produce, generate, drafts, review (that orchestrator writes drafts and would
 * duplicate check-meta/check-content), intel-act (plan it yourself after).
 */

import type { SiteType } from '../shared/sites/types.js';

export const SUITE_IDS = ['free', 'search', 'market', 'full-suite'] as const;
export type SuiteId = (typeof SUITE_IDS)[number];

/** Highest spend class the step actually hits at this suite level. */
export type CostBand = 'free' | 'paid-api' | 'llm';

const SUITE_RANK: Record<SuiteId, number> = {
  free: 0,
  search: 1,
  market: 2,
  'full-suite': 3,
};

/** Old names that still parse, mapped onto a canonical SuiteId. */
export const DEPRECATED_SUITE_ALIASES: Record<string, SuiteId> = {
  'free-plus': 'market',
  free_plus: 'market',
  freeplus: 'market',
};

export const SUITE_ALIASES: Record<string, SuiteId> = {
  free: 'free',
  search: 'search',
  market: 'market',
  ...DEPRECATED_SUITE_ALIASES,
  'full-suite': 'full-suite',
  full: 'full-suite',
  fullsuite: 'full-suite',
};

/**
 * Intelligence npm scripts that exist but are not suite steps.
 * Aliases point at a command already listed; the rest are writers, publishers,
 * or follow-up planners the suite must not auto-run.
 */
export const NEVER_IN_SUITE: ReadonlyArray<{ script: string; reason: string }> = [
  { script: 'hydrate-queues', reason: 'alias of hydrate' },
  {
    script: 'review',
    reason: 'orchestrator that writes drafts and duplicates check-*/optimize-*',
  },
  { script: 'intel-act', reason: 'follow-up planner; run after the suite if you want a command list' },
  { script: 'intel-brief', reason: 'paid Claude synthesis; opt in after the suite with --brief' },
];

export interface StepUpgrade {
  /** Replace extra argv (not including --site). Pass [] to drop flags such as --dry-run. */
  args?: string[];
  cost?: CostBand;
  why?: string;
}

export interface SuiteStepDef {
  /** package.json script name */
  script: string;
  /** Lowest suite that includes this step. Higher suites inherit. */
  from: SuiteId;
  /** Spend class at `from` (before any upgrade). */
  cost: CostBand;
  /**
   * Why this band — cite the command's actual imports/flags so a later reader
   * can re-check instead of trusting the label.
   */
  why: string;
  /** Extra argv after `npm run <script> -- --site <id>`. */
  args?: string[];
  /**
   * Replace args/cost/why starting at that suite. Used when the same script
   * is GSC-only with a flag (free) and an LLM writer without it (full-suite).
   */
  upgradeFrom?: Partial<Record<SuiteId, StepUpgrade>>;
  /** Skip when SiteConfig.aeoEnabled is false (aeo-monitor, hydrate, prospect). */
  requiresAeo?: boolean;
  /** Forward suite `--force` (paid-intel cache bypass). Not optimize-meta's cooldown --force. */
  acceptsForce?: boolean;
  /**
   * Env vars that must all be set for the step to run. An optional connector whose
   * keys are missing is SKIPPED (shown with the reason), never run and never failed.
   */
  requiresEnv?: string[];
  /** Run only for these SiteConfig.siteType values (local-presence for 'local', store-presence for 'store'). */
  siteTypes?: SiteType[];
}

export interface ResolvedStep {
  script: string;
  cost: CostBand;
  why: string;
  args: string[];
  acceptsForce: boolean;
  requiresAeo: boolean;
  requiresEnv: string[];
  skipReason?: string;
}

/**
 * Ordered producers, then `intelligence` synthesis last.
 *
 * Order notes:
 *   - health first: writes seo-snapshots (ontology seed).
 *   - site-recs after the local reports it reads (engagement, page-meta, indexation).
 *   - aeo-monitor before prospect so a full-suite pass can feed citation targets.
 *   - hydrate after aeo-monitor (needs aeo-gaps.json); queues only, never publish.
 */
export const SUITE_STEPS: readonly SuiteStepDef[] = [
  // ── free: GSC / GA4 / content-store read / local ────────────────────────────
  {
    script: 'health',
    from: 'free',
    cost: 'free',
    why: 'gsc.ts + ga4.ts; writes seo-snapshots. Header: no AI calls.',
  },
  {
    script: 'ai-referrals',
    from: 'free',
    cost: 'free',
    why: 'GA4 Data API only; equal-window AI source, landing page, country, and site conversion diagnostic.',
    args: ['--soft-fail'],
  },
  {
    script: 'engagement',
    from: 'free',
    cost: 'free',
    why: 'GA4 Data API only (googleapis + ga4.ts). Counterpart to health.',
  },
  {
    script: 'paid',
    from: 'free',
    cost: 'free',
    why: 'GA4 Data API only: imported ad cost (advertiserAdCost by campaign) joined to key events. No Ads API call, no per-call fee. Writes a dated paid-analysis report.',
  },
  {
    // Optional connector. Without SINGULAR_API_KEY the step is skipped, not failed.
    script: 'singular',
    from: 'free',
    cost: 'free',
    why: 'Singular Reporting API (async report jobs) on the account plan, no per-call fee. Optional: needs SINGULAR_API_KEY. Feeds the ontology seed that conversion-gap and channel-yield read. GA4/GSC optional; a missing one makes the run degraded.',
    requiresEnv: ['SINGULAR_API_KEY'],
  },
  {
    script: 'singular-paid',
    from: 'free',
    cost: 'free',
    why: 'Singular Reporting API: campaign spend to installs and mature revenue. Optional: needs SINGULAR_API_KEY. Reads local backend aggregate exports when you provide them (docs/sources/paid-attribution.md).',
    requiresEnv: ['SINGULAR_API_KEY'],
  },
  {
    script: 'app-store',
    from: 'free',
    cost: 'free',
    why: 'App Store Connect Analytics Reports, read-only (ES256 JWT, no per-call fee). Optional: needs ASC_ISSUER_ID, ASC_KEY_ID, ASC_PRIVATE_KEY_PATH and an app id (ASC_APP_ID or the site config). Keep it in the suite: Apple stops an ongoing analytics request nobody reads.',
    requiresEnv: ['ASC_ISSUER_ID', 'ASC_KEY_ID', 'ASC_PRIVATE_KEY_PATH'],
  },
  {
    script: 'attribution',
    from: 'free',
    cost: 'free',
    why: 'Reads the local Singular and paid snapshots only; no network call. Optional: has nothing to compare unless the singular step has run, so it follows SINGULAR_API_KEY.',
    requiresEnv: ['SINGULAR_API_KEY'],
  },
  {
    script: 'decay',
    from: 'free',
    cost: 'free',
    why: 'querySearchAnalytics (GSC). Header: GSC only, free.',
  },
  {
    script: 'cannibalization',
    from: 'free',
    cost: 'free',
    why: 'querySearchAnalytics (GSC). Header: no AI, no scraping.',
  },
  {
    script: 'rising-queries',
    from: 'free',
    cost: 'free',
    why: 'querySearchAnalytics (GSC) + local intent classifier.',
  },
  {
    script: 'check-meta',
    from: 'free',
    cost: 'free',
    why: 'getDailyPageMetrics / querySearchAnalytics (GSC). Reads meta-optimization-log.json.',
  },
  {
    script: 'check-content',
    from: 'free',
    cost: 'free',
    why: 'getDailyPageMetrics (GSC). Reads content-optimization-log.json.',
  },
  {
    script: 'link-audit',
    from: 'free',
    cost: 'free',
    why: 'Content-store read. Default writes nothing back; no --sync-registry.',
  },
  {
    script: 'indexation',
    from: 'free',
    cost: 'free',
    why: 'GSC URL Inspection API (url-inspection.ts) + optional live fetch --agent-check. Quota, not a paid third party.',
    args: ['--agent-check'],
  },
  {
    script: 'local-presence',
    from: 'free',
    cost: 'free',
    why: 'Plain fetch of the site\'s own pages: name, address and phone on each, and the LocalBusiness markup (shared/local/nap.ts). Local businesses only (siteType "local"). Ontology seed (local-snapshots).',
    args: ['--free'],
    siteTypes: ['local'],
    upgradeFrom: {
      market: {
        args: [],
        cost: 'paid-api',
        why: 'Adds map results for each local.mapsQueries entry: Firecrawl firecrawl-maps businesses/search, 10 credits a query (shared/local/maps.ts).',
      },
    },
  },
  {
    script: 'store-presence',
    from: 'free',
    cost: 'free',
    why: 'Plain fetch of the product pages: schema.org Product and Offer data (shared/store/product.ts). Online stores only (siteType "store"). Ontology seed (store-snapshots).',
    args: ['--free'],
    siteTypes: ['store'],
    upgradeFrom: {
      market: {
        args: [],
        cost: 'paid-api',
        why: 'Adds shopping results for each store.shoppingQueries entry: Firecrawl cloro search/google product cards, 5 credits a query (shared/store/shopping.ts).',
      },
    },
  },
  {
    script: 'page-meta',
    from: 'free',
    cost: 'free',
    why: 'GSC getPageTotals + live HTML titles. --dry-run returns before askClaudeJson.',
    args: ['--dry-run'],
    upgradeFrom: {
      'full-suite': {
        args: [],
        cost: 'llm',
        why: 'askClaudeJson proposals → research/page-meta-proposals.md (page routes, not the content store).',
      },
    },
  },
  {
    script: 'optimize-content',
    from: 'free',
    cost: 'free',
    why: 'diagnoseArticles is GSC-only; --diagnose-only returns before enhanceArticle (Claude + Google search via Firecrawl).',
    args: ['--diagnose-only'],
    upgradeFrom: {
      'full-suite': {
        args: ['--dry-run'],
        cost: 'llm',
        why: 'enhance.ts askClaudeJson + searchGoogle; --dry-run skips drafts.',
      },
    },
  },
  {
    script: 'site-recs',
    from: 'free',
    cost: 'free',
    why: 'Combines local engagement / page-meta / indexation artifacts. --skip-agentic avoids npx is-agentic.',
    args: ['--skip-agentic'],
    upgradeFrom: {
      'full-suite': {
        args: [],
        why: 'Same cover sheet plus domain-level npx is-agentic (not a paid intel API).',
      },
    },
  },

  // ── search: search paid APIs (DataForSEO Labs/SERP + Serper). 1–2× week ─
  {
    script: 'keyword-intel',
    from: 'search',
    cost: 'paid-api',
    why: 'dataforseo.ts Labs (getRankedKeywords / domain overview). Writes keyword-intel-snapshots.',
    acceptsForce: true,
  },
  {
    script: 'ranks',
    from: 'search',
    cost: 'paid-api',
    why: 'dataforseo.ts getOrganicSerp. Live SERP for intended keywords; GSC cannot see zero-impression queries.',
    acceptsForce: true,
  },
  {
    script: 'serp-check',
    from: 'search',
    cost: 'paid-api',
    why: 'serper.ts searchGoogleRaw (Cloro Google search via Firecrawl, 5 credits) + getAiOverview (+2). Not ChatGPT/Gemini.',
  },

  // ── market: community / competitive paid tools (Firecrawl) ─────────
  {
    script: 'reddit',
    from: 'market',
    cost: 'paid-api',
    why: 'Firecrawl (ScrapeCreators) Reddit search, curated subreddit feeds and the busiest brand/competitor comment threads, 1 Firecrawl credit per call. Needs FIRECRAWL_API_KEY (fails without it). Responses are cached 7 days, --force re-spends. Ontology seed (reddit-snapshots).',
    acceptsForce: true,
  },
  {
    script: 'competitor-content',
    from: 'market',
    cost: 'paid-api',
    why: 'exa.ts discovery through Firecrawl web search (with page contents). Ontology seed.',
    acceptsForce: true,
  },
  {
    script: 'ads-intel',
    from: 'market',
    cost: 'paid-api',
    why: 'Firecrawl (Adyntel) reads one Meta Ad Library page and one Google Ads Transparency page per advertiser in sites/<id>/ads-intel.json, by its domain. Needs FIRECRAWL_API_KEY (fails without it); does nothing when no advertiser is listed. 5 Firecrawl credits per Meta page and 10 per Google page (copy text included), empty pages free; responses are cached 7 days, --force re-spends. Ontology seed (ads-intel-snapshots).',
    acceptsForce: true,
  },
  {
    script: 'social',
    from: 'market',
    cost: 'paid-api',
    why: 'Firecrawl (ScrapeCreators) reads Instagram, TikTok or Facebook posts per enabled account in sites/<id>/social-accounts.json. Needs FIRECRAWL_API_KEY (fails without it); does nothing when no account is listed. 1 Firecrawl credit per page of about a dozen posts; responses are cached 7 days, --force re-spends. Only a full run (no --account/--platform/--*-only filter) replaces latest.json, the seed the ontology reads; the rules count competitor accounts only, so list your own accounts as enabled: false to save spend. Ontology seed (social-snapshots).',
    acceptsForce: true,
  },

  // ── full-suite: LLM / AEO. aeo-monitor before prospect so citation targets exist.
  {
    script: 'aeo-monitor',
    from: 'full-suite',
    cost: 'llm',
    why: 'openai.ts + gemini-text.ts + analyzeGaps (Claude) + scrapePage (Firecrawl) + Google AI Overviews via Firecrawl.',
    requiresAeo: true,
  },
  {
    script: 'hydrate',
    from: 'full-suite',
    cost: 'llm',
    why: 'hydrate/expand.ts askClaudeJson + coverage.ts Google search + score-keywords.ts DataForSEO tools, both via Firecrawl. Writes queues, never publishes.',
    requiresAeo: true,
  },
  {
    script: 'prospect',
    from: 'full-suite',
    cost: 'paid-api',
    why: 'serper.ts searchGoogle + dataforseo getBacklinksSummary (--backlinks), both via Firecrawl. Citation targets from aeo-history.json; skipped when AEO is paused.',
    args: ['--backlinks'],
    acceptsForce: true,
    requiresAeo: true,
  },
  {
    script: 'optimize-meta',
    from: 'full-suite',
    cost: 'llm',
    why: 'askClaudeJson + searchGoogle. --dry-run proposes; skips drafts and --apply-live.',
    args: ['--dry-run'],
  },

  // ── always last: local ontology synthesis (no APIs) ──────────────────
  {
    script: 'intelligence',
    from: 'free',
    cost: 'free',
    why: 'ontology buildIntelligence — reads local snapshots and the action ledger (Neon); no paid/LLM calls.',
  },
];

export function parseSuiteId(raw: string | undefined): SuiteId | undefined {
  if (!raw) return undefined;
  return SUITE_ALIASES[raw.trim().toLowerCase()];
}

export function deprecatedAliasOf(raw: string | undefined): SuiteId | undefined {
  if (!raw) return undefined;
  return DEPRECATED_SUITE_ALIASES[raw.trim().toLowerCase()];
}

export function suiteContains(parent: SuiteId, child: SuiteId): boolean {
  return SUITE_RANK[parent] >= SUITE_RANK[child];
}

function applyUpgrade(def: SuiteStepDef, suite: SuiteId): Pick<ResolvedStep, 'args' | 'cost' | 'why'> {
  let args = def.args ? [...def.args] : [];
  let cost = def.cost;
  let why = def.why;
  const rank = SUITE_RANK[suite];
  for (const id of SUITE_IDS) {
    if (SUITE_RANK[id] > rank) continue;
    const upgrade = def.upgradeFrom?.[id];
    if (!upgrade) continue;
    if (upgrade.args !== undefined) args = [...upgrade.args];
    if (upgrade.cost) cost = upgrade.cost;
    if (upgrade.why) why = upgrade.why;
  }
  return { args, cost, why };
}

export interface ResolveSuiteOptions {
  aeoEnabled?: boolean;
  /** SiteConfig.siteType; steps limited to other types are skipped. Default 'website'. */
  siteType?: SiteType;
  /** Environment used to check `requiresEnv`. Defaults to process.env. */
  env?: Record<string, string | undefined>;
  only?: string[];
  skip?: string[];
}

/**
 * Membership for one suite, in run order. Steps the suite does not include are
 * omitted; AEO / --only / --skip land on `skipReason` so the runner can print them.
 */
export function resolveSuite(suite: SuiteId, opts: ResolveSuiteOptions = {}): ResolvedStep[] {
  const aeoEnabled = opts.aeoEnabled ?? true;
  const env = opts.env ?? process.env;
  const only = normalizeNameList(opts.only);
  const skip = new Set(normalizeNameList(opts.skip));

  const included = SUITE_STEPS.filter((def) => suiteContains(suite, def.from)).map((def) => {
    const upgraded = applyUpgrade(def, suite);
    const step: ResolvedStep = {
      script: def.script,
      cost: upgraded.cost,
      why: upgraded.why,
      args: upgraded.args,
      acceptsForce: Boolean(def.acceptsForce),
      requiresAeo: Boolean(def.requiresAeo),
      requiresEnv: def.requiresEnv ?? [],
    };
    if (def.siteTypes && !def.siteTypes.includes(opts.siteType ?? 'website')) {
      step.skipReason = `only for ${def.siteTypes.join(' or ')} sites (siteType)`;
    } else if (step.requiresAeo && !aeoEnabled) {
      step.skipReason = 'AEO paused for this site';
    } else {
      const missing = step.requiresEnv.filter((name) => !env[name]?.trim());
      if (missing.length) step.skipReason = `${missing.join(', ')} not set (optional connector)`;
    }
    return step;
  });

  return included.map((step) => {
    if (step.skipReason) return step;
    if (only && !only.includes(step.script)) {
      return { ...step, skipReason: 'not in --only' };
    }
    if (skip.has(step.script)) {
      return { ...step, skipReason: '--skip' };
    }
    return step;
  });
}

function normalizeNameList(values: string[] | undefined): string[] | undefined {
  if (!values?.length) return undefined;
  const names = values
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter(Boolean);
  return names.length ? names : undefined;
}

/** argv for `spawnSync('npm', …)` — no shell string. */
export function npmArgsForStep(
  step: ResolvedStep,
  opts: { siteId: string; force?: boolean },
): string[] {
  const flags = ['--site', opts.siteId, ...step.args];
  if (opts.force && step.acceptsForce && !flags.includes('--force')) {
    flags.push('--force');
  }
  return ['run', step.script, '--', ...flags];
}

export function formatNpmCommand(npmArgs: string[]): string {
  return `npm ${npmArgs.join(' ')}`;
}

export function parseNameList(raw: string | undefined): string[] {
  return normalizeNameList(raw ? [raw] : undefined) ?? [];
}
