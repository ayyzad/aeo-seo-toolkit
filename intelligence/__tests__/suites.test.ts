import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEPRECATED_SUITE_ALIASES,
  NEVER_IN_SUITE,
  npmArgsForStep,
  parseSuiteId,
  resolveSuite,
  SUITE_IDS,
  SUITE_STEPS,
  suiteContains,
  type CostBand,
  type SuiteId,
} from '../suites.js';

const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf-8')) as {
  scripts: Record<string, string>;
};

function scriptsOf(suite: SuiteId, opts?: { aeoEnabled?: boolean }): string[] {
  return resolveSuite(suite, { env: {}, ...opts })
    .filter((s) => !s.skipReason)
    .map((s) => s.script);
}

function costsOf(suite: SuiteId): CostBand[] {
  return [
    ...new Set(
      resolveSuite(suite, { env: {} })
        .filter((s) => !s.skipReason)
        .map((s) => s.cost),
    ),
  ];
}

describe('parseSuiteId', () => {
  it('accepts canonical ids and aliases (free-plus → market, full → full-suite)', () => {
    expect(parseSuiteId('free')).toBe('free');
    expect(parseSuiteId('search')).toBe('search');
    expect(parseSuiteId('market')).toBe('market');
    expect(parseSuiteId('full-suite')).toBe('full-suite');
    expect(parseSuiteId('full')).toBe('full-suite');
    expect(parseSuiteId('free-plus')).toBe('market');
    expect(parseSuiteId('FREE-PLUS')).toBe('market');
    expect(parseSuiteId('freeplus')).toBe('market');
    expect(parseSuiteId('nope')).toBeUndefined();
    expect(parseSuiteId(undefined)).toBeUndefined();
  });

  it('keeps free-plus as a deprecated alias of market, not a suite id', () => {
    expect(DEPRECATED_SUITE_ALIASES['free-plus']).toBe('market');
    expect(SUITE_IDS).not.toContain('free-plus');
  });
});

describe('optional connector steps', () => {
  const connectors = ['singular', 'singular-paid', 'app-store', 'attribution'];
  const asc = { ASC_ISSUER_ID: 'i', ASC_KEY_ID: 'k', ASC_PRIVATE_KEY_PATH: '/tmp/k.p8' };

  it('are in the free suite but skipped, with the reason, when their keys are unset', () => {
    const steps = resolveSuite('free', { env: {} });
    for (const name of connectors) {
      const step = steps.find((s) => s.script === name)!;
      expect(step).toBeDefined();
      expect(step.cost).toBe('free');
      expect(step.skipReason).toMatch(/not set \(optional connector\)/);
    }
    expect(steps.find((s) => s.script === 'singular')!.skipReason).toContain('SINGULAR_API_KEY');
    expect(steps.find((s) => s.script === 'app-store')!.skipReason).toContain('ASC_PRIVATE_KEY_PATH');
  });

  it('run when every required variable is set, and blank values do not count', () => {
    const on = resolveSuite('free', { env: { SINGULAR_API_KEY: 'k', ...asc } });
    for (const name of connectors) expect(on.find((s) => s.script === name)!.skipReason).toBeUndefined();
    const blank = resolveSuite('free', { env: { SINGULAR_API_KEY: '  ' } });
    expect(blank.find((s) => s.script === 'singular')!.skipReason).toBeDefined();
    const partial = resolveSuite('free', { env: { ASC_ISSUER_ID: 'i' } });
    expect(partial.find((s) => s.script === 'app-store')!.skipReason).toContain('ASC_KEY_ID');
  });

  it('every script they run exists in package.json', () => {
    for (const name of connectors) expect(pkg.scripts[name]).toBeDefined();
  });
});

describe('suite membership', () => {
  it('nests free ⊂ search ⊂ market ⊂ full-suite by script identity', () => {
    const free = new Set(scriptsOf('free'));
    const search = new Set(scriptsOf('search'));
    const market = new Set(scriptsOf('market'));
    const full = new Set(scriptsOf('full-suite'));
    for (const s of free) expect(search.has(s)).toBe(true);
    for (const s of search) expect(market.has(s)).toBe(true);
    for (const s of market) expect(full.has(s)).toBe(true);
    expect(suiteContains('full-suite', 'free')).toBe(true);
    expect(suiteContains('market', 'search')).toBe(true);
    expect(suiteContains('search', 'market')).toBe(false);
    expect(suiteContains('free', 'full-suite')).toBe(false);
  });

  it('free is GSC/GA4/content-store/local only — no paid APIs or LLMs', () => {
    expect(scriptsOf('free')).toEqual([
      'health',
      'ai-referrals',
      'engagement',
      'paid',
      'decay',
      'cannibalization',
      'rising-queries',
      'check-meta',
      'check-content',
      'link-audit',
      'indexation',
      'page-meta',
      'optimize-content',
      'site-recs',
      'intelligence',
    ]);
    expect(costsOf('free')).toEqual(['free']);
    const pageMeta = resolveSuite('free').find((s) => s.script === 'page-meta')!;
    expect(pageMeta.args).toEqual(['--dry-run']);
    const opt = resolveSuite('free').find((s) => s.script === 'optimize-content')!;
    expect(opt.args).toEqual(['--diagnose-only']);
    const recs = resolveSuite('free').find((s) => s.script === 'site-recs')!;
    expect(recs.args).toEqual(['--skip-agentic']);
  });

  it('search adds search paid APIs only — no channel intel, prospect, or LLM writers', () => {
    const added = scriptsOf('search').filter((s) => !scriptsOf('free').includes(s));
    expect(added).toEqual(['keyword-intel', 'ranks', 'serp-check']);
    expect(costsOf('search').sort()).toEqual(['free', 'paid-api']);
    expect(scriptsOf('search')).not.toContain('reddit');
    expect(scriptsOf('search')).not.toContain('competitor-content');
    expect(scriptsOf('search')).not.toContain('ads-intel');
    expect(scriptsOf('search')).not.toContain('social');
    expect(scriptsOf('search')).not.toContain('prospect');
    expect(scriptsOf('search')).not.toContain('aeo-monitor');
    expect(scriptsOf('search')).not.toContain('hydrate');
    expect(scriptsOf('search')).not.toContain('optimize-meta');
    const opt = resolveSuite('search').find((s) => s.script === 'optimize-content')!;
    expect(opt.args).toEqual(['--diagnose-only']);
    expect(opt.cost).toBe('free');
  });

  it('market adds community/competitor collectors, still no LLM writers or prospect', () => {
    const added = scriptsOf('market').filter((s) => !scriptsOf('search').includes(s));
    expect(added).toEqual(['reddit', 'competitor-content', 'ads-intel', 'social']);
    expect(costsOf('market').sort()).toEqual(['free', 'paid-api']);
    expect(scriptsOf('market')).not.toContain('aeo-monitor');
    expect(scriptsOf('market')).not.toContain('hydrate');
    expect(scriptsOf('market')).not.toContain('optimize-meta');
    expect(scriptsOf('market')).not.toContain('prospect');
    const pageMeta = resolveSuite('market').find((s) => s.script === 'page-meta')!;
    expect(pageMeta.args).toEqual(['--dry-run']);
    expect(pageMeta.cost).toBe('free');
  });

  it('full-suite adds AEO/LLM pieces and upgrades flags — never produce/publish', () => {
    const added = scriptsOf('full-suite').filter((s) => !scriptsOf('market').includes(s));
    expect(added).toEqual(['aeo-monitor', 'hydrate', 'prospect', 'optimize-meta']);
    expect(costsOf('full-suite').sort()).toEqual(['free', 'llm', 'paid-api']);

    const pageMeta = resolveSuite('full-suite').find((s) => s.script === 'page-meta')!;
    expect(pageMeta.args).toEqual([]);
    expect(pageMeta.cost).toBe('llm');

    const opt = resolveSuite('full-suite').find((s) => s.script === 'optimize-content')!;
    expect(opt.args).toEqual(['--dry-run']);
    expect(opt.cost).toBe('llm');

    const prospect = resolveSuite('full-suite').find((s) => s.script === 'prospect')!;
    expect(prospect.args).toEqual(['--backlinks']);
    expect(prospect.cost).toBe('paid-api');
    expect(prospect.requiresAeo).toBe(true);

    const recs = resolveSuite('full-suite').find((s) => s.script === 'site-recs')!;
    expect(recs.args).toEqual([]);

    const meta = resolveSuite('full-suite').find((s) => s.script === 'optimize-meta')!;
    expect(meta.args).toEqual(['--dry-run']);

    expect(scriptsOf('full-suite')).not.toContain('produce');
    expect(scriptsOf('full-suite')).not.toContain('review');
    expect(scriptsOf('full-suite')).not.toContain('intel-act');
  });

  it('runs aeo-monitor before prospect so a full pass can feed citation targets', () => {
    const names = scriptsOf('full-suite');
    expect(names.indexOf('aeo-monitor')).toBeLessThan(names.indexOf('hydrate'));
    expect(names.indexOf('hydrate')).toBeLessThan(names.indexOf('prospect'));
    expect(names.at(-1)).toBe('intelligence');
  });

  it('skips AEO monitor/hydrate/prospect when the site has aeoEnabled: false', () => {
    const steps = resolveSuite('full-suite', { aeoEnabled: false });
    const aeo = steps.find((s) => s.script === 'aeo-monitor')!;
    const hydrate = steps.find((s) => s.script === 'hydrate')!;
    const prospect = steps.find((s) => s.script === 'prospect')!;
    expect(aeo.skipReason).toMatch(/AEO paused/);
    expect(hydrate.skipReason).toMatch(/AEO paused/);
    expect(prospect.skipReason).toMatch(/AEO paused/);
    expect(steps.find((s) => s.script === 'health')!.skipReason).toBeUndefined();
  });

  it('honours --only and --skip without dropping the listing', () => {
    const steps = resolveSuite('free', { only: ['health', 'intelligence'], skip: ['health'] });
    expect(steps.find((s) => s.script === 'health')!.skipReason).toBe('--skip');
    expect(steps.find((s) => s.script === 'engagement')!.skipReason).toBe('not in --only');
    expect(steps.find((s) => s.script === 'intelligence')!.skipReason).toBeUndefined();
  });
});

describe('npm argv', () => {
  it('builds an argv array with --site, never a shell string', () => {
    const step = resolveSuite('free').find((s) => s.script === 'page-meta')!;
    expect(npmArgsForStep(step, { siteId: 'example-site' })).toEqual([
      'run',
      'page-meta',
      '--',
      '--site',
      'example-site',
      '--dry-run',
    ]);
  });

  it('forwards --force only to paid collectors that accept it', () => {
    const reddit = resolveSuite('market').find((s) => s.script === 'reddit')!;
    const social = resolveSuite('market').find((s) => s.script === 'social')!;
    const adsIntel = resolveSuite('market').find((s) => s.script === 'ads-intel')!;
    expect(npmArgsForStep(social, { siteId: 'example-site', force: true })).toContain('--force');
    expect(npmArgsForStep(adsIntel, { siteId: 'example-site', force: true })).toContain('--force');
    // A filtered social run does not replace latest.json, so the suite runs it unfiltered.
    expect(social.args).toEqual([]);
    const ranks = resolveSuite('search').find((s) => s.script === 'ranks')!;
    const health = resolveSuite('free').find((s) => s.script === 'health')!;
    expect(npmArgsForStep(reddit, { siteId: 'example-site', force: true })).toContain('--force');
    expect(npmArgsForStep(ranks, { siteId: 'example-site', force: true })).toContain('--force');
    expect(npmArgsForStep(health, { siteId: 'example-site', force: true })).not.toContain('--force');
  });
});

describe('coverage vs package.json', () => {
  it('classifies every intelligence command script as a step or NEVER_IN_SUITE', () => {
    const intelScripts = Object.entries(pkg.scripts)
      .filter(([, cmd]) => cmd.includes('intelligence/commands/'))
      .map(([name]) => name);

    const listed = new Set([
      ...SUITE_STEPS.map((s) => s.script),
      ...NEVER_IN_SUITE.map((s) => s.script),
      'intel-suite',
      'intel:free',
      'intel:search',
      'intel:market',
      'intel:free-plus',
      'intel:full',
    ]);

    const missing = intelScripts.filter((name) => !listed.has(name));
    expect(missing).toEqual([]);
  });

  it('every step script exists in package.json', () => {
    for (const step of SUITE_STEPS) {
      expect(pkg.scripts[step.script], step.script).toMatch(/intelligence\/commands\//);
    }
  });

  it('knows all four suite ids and wires npm aliases', () => {
    expect(SUITE_IDS).toEqual(['free', 'search', 'market', 'full-suite']);
    expect(pkg.scripts['intel:free']).toMatch(/--suite free\b/);
    expect(pkg.scripts['intel:search']).toMatch(/--suite search\b/);
    expect(pkg.scripts['intel:market']).toMatch(/--suite market\b/);
    expect(pkg.scripts['intel:full']).toMatch(/--suite full-suite\b/);
    expect(pkg.scripts['intel:free-plus']).toMatch(/--suite free-plus\b/);
  });
});

describe('business-type steps', () => {
  it('runs local-presence and store-presence only for their site type', () => {
    expect(scriptsOf('free')).not.toContain('local-presence');
    expect(scriptsOf('free')).not.toContain('store-presence');
    const local = resolveSuite('free', { env: {}, siteType: 'local' });
    expect(local.find((s) => s.script === 'local-presence')!.skipReason).toBeUndefined();
    expect(local.find((s) => s.script === 'store-presence')!.skipReason).toMatch(/only for store/);
    expect(resolveSuite('free', { env: {}, siteType: 'store' }).find((s) => s.script === 'store-presence')!.skipReason).toBeUndefined();
  });
});
