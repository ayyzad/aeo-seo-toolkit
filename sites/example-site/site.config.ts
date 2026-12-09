import { optional } from '../../shared/config.js';
import type { SiteConfig } from '../../shared/sites/types.js';

/**
 * Brewline is a fictional home-espresso brand. This folder is a complete, working example of a
 * site: copy it (or run `npm run setup`) to add your own. Nothing here is real data.
 */
const siteConfig: SiteConfig = {
  id: 'example-site',
  displayName: 'Brewline',
  domain: 'brewline.example',
  about:
    'Brewline makes compact home espresso machines and a bean subscription for people who want café-quality coffee without a café-sized budget.',
  contentTypes: [
    {
      name: 'guides',
      wordCount: { min: 1200, max: 2000 },
      briefInstructions:
        'Answer one buying or how-to question completely. Lead with the direct answer, then the reasoning, then what to do next. Name specific products and numbers.',
      queueFields: ['keywords', 'questions'],
    },
    {
      name: 'comparisons',
      wordCount: { min: 1000, max: 1800 },
      briefInstructions:
        'Compare options fairly: criteria first, a table, then a recommendation by use case. Say where the competitor is the better choice.',
      queueFields: ['keywords', 'questions'],
    },
    {
      name: 'hub-article',
      wordCount: { min: 2000, max: 4500 },
      briefInstructions:
        'A pillar page for the whole topic cluster: link every existing spoke and leave natural hooks for planned ones.',
      queueFields: ['keywords', 'questions'],
    },
  ],
  // Posts are written as Markdown files under sites/example-site/content. Switch to
  // { kind: 'sanity', projectId, dataset, apiToken } to publish to a Sanity dataset instead.
  output: { kind: 'markdown', dir: 'content' },
  aeoEnabled: true,
  aeoAccuracy: {
    positiveSignals: ['espresso', 'home barista', 'bean subscription', 'brewline'],
    negativeSignals: ['recalled', 'discontinued', 'out of business'],
  },
  draftsDir: 'drafts',
  neverName: [],
  analytics: {
    get gscSiteUrl() { return optional('EXAMPLE_GSC_SITE_URL', 'sc-domain:brewline.example'); },
    get ga4PropertyId() { return optional('EXAMPLE_GA4_PROPERTY_ID', ''); },
    get primaryKeyEvent() { return optional('EXAMPLE_GA4_PRIMARY_KEY_EVENT', 'purchase'); },
    storeCountries: ['usa', 'can'],
    brandTerms: ['brewline'],
    engagementEvents: [],
    storefrontKind: 'market',
    // OPTIONAL connectors: Brewline's companion app. Nothing runs unless the matching keys are in .env
    // (SINGULAR_API_KEY, ASC_*). `npm run doctor` shows them as skipped until then.
    get appStore() { return { appId: optional('EXAMPLE_ASC_APP_ID', optional('ASC_APP_ID', '')) }; },
    attribution: {
      // Cohort events for the activation table (ids from Singular -> Events; `registration` is the new-user
      // event). Left unset, the funnel runs and the activation table is skipped:
      // events: [{ key: 'registration', id: '<singular event id>', label: 'Registered', unit: 'users' }],
      skipLandingPrefixes: ['/go', '/refer/'],
    },
  },
};

export default siteConfig;
