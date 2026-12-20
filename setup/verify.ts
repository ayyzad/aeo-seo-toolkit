import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import chalk from 'chalk';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { readJson, siteDir } from './lib.js';
import { SITES } from '../sites/index.js';
import { productPageUrls } from '../shared/store/product.js';

export interface Finding { level: 'error' | 'warn'; file: string; message: string }

const VALUES = new Set(['high', 'medium', 'low']);
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Structural checks on a site's data files. No network, no model calls. */
export function verifySite(id: string): Finding[] {
  const dir = siteDir(id);
  const out: Finding[] = [];
  const err = (file: string, message: string) => out.push({ level: 'error', file, message });
  const warn = (file: string, message: string) => out.push({ level: 'warn', file, message });
  const need = <T,>(file: string): T | null => {
    const v = readJson<T>(resolve(dir, file));
    if (!v) err(file, existsSync(resolve(dir, file)) ? 'not valid JSON' : 'missing');
    return v;
  };

  if (!existsSync(resolve(dir, 'site.config.ts'))) err('site.config.ts', 'missing');

  const kit = need<any>('brand-kit.json');
  if (kit) {
    for (const k of ['brandName', 'domain', 'about', 'voice']) if (!kit.foundations?.[k]) err('brand-kit.json', `foundations.${k} is empty`);
    if ((kit.contentTypes?.general?.length ?? 0) < 3) err('brand-kit.json', 'contentTypes.general needs at least 3 rules');
    if (!kit.writingRules?.seo?.length) err('brand-kit.json', 'writingRules.seo is empty');
  }

  const kb = need<any>('knowledge-base.json');
  if (kb) {
    if (!kb.product?.name || !kb.product?.description) err('knowledge-base.json', 'product.name and product.description are required');
    if ((kb.product?.keyFeatures?.length ?? 0) < 3) err('knowledge-base.json', 'product.keyFeatures needs at least 3 items');
    if ((kb.competitors?.length ?? 0) < 3) err('knowledge-base.json', 'competitors needs at least 3 entries');
    if ((kb.searchQueries?.length ?? 0) < 3) err('knowledge-base.json', 'searchQueries needs at least 3 entries');
  }

  const clusters = need<any[]>('clusters.json');
  const clusterIds = new Set<string>();
  if (clusters) {
    if (clusters.length < 2) err('clusters.json', 'needs at least 2 topic clusters');
    for (const c of clusters) {
      clusterIds.add(c.id);
      if (!KEBAB.test(c.id ?? '')) err('clusters.json', `cluster id "${c.id}" must be kebab-case`);
      for (const k of ['title', 'targetKeyword', 'description', 'category']) if (!c[k]) err('clusters.json', `cluster "${c.id}" is missing ${k}`);
    }
  }

  const brands = need<{ brands: any[] }>('ontology/maps/brands.json');
  if (brands) {
    const own = brands.brands.filter((b) => b.role === 'own');
    if (own.length !== 1) err('ontology/maps/brands.json', `exactly one brand needs role "own" (found ${own.length})`);
    if (brands.brands.filter((b) => b.role === 'competitor').length < 3) err('ontology/maps/brands.json', 'needs at least 3 competitors');
    const slugs = new Set<string>();
    for (const b of brands.brands) {
      if (slugs.has(b.slug)) err('ontology/maps/brands.json', `duplicate slug "${b.slug}"`);
      slugs.add(b.slug);
      if (!b.name || !b.aliases?.length) err('ontology/maps/brands.json', `brand "${b.slug}" needs a name and at least one alias`);
      if (!b.domains?.length) warn('ontology/maps/brands.json', `brand "${b.slug}" has no domains, so citations of its site will not be matched to it`);
    }
  }

  const themes = need<{ themes: any[] }>('ontology/maps/themes.json');
  const themeCodes = new Set((themes?.themes ?? []).map((t) => t.code));
  if (themes && themes.themes.length < 3) err('ontology/maps/themes.json', 'needs at least 3 themes');

  const intents = need<{ intents: any[] }>('ontology/maps/intents.json');
  const intentIds = new Set((intents?.intents ?? []).map((t) => t.id));
  if (intents) {
    if (intents.intents.length < 5) err('ontology/maps/intents.json', 'needs at least 5 intents');
    for (const i of intents.intents) if (!VALUES.has(i.value)) err('ontology/maps/intents.json', `intent "${i.id}" value must be high | medium | low`);
  }

  const facts = readJson<any>(resolve(dir, 'ontology/maps/facts.json'));
  if (!facts) warn('ontology/maps/facts.json', 'missing: AEO accuracy checks and misconception tracking stay off until you add facts');
  else if (!facts.facts?.length) warn('ontology/maps/facts.json', 'no facts yet: add what is true about the brand so wrong AI claims can be detected');

  const prompts = need<{ prompts: any[] }>('ontology/maps/prompts.json');
  if (prompts) {
    const ids = new Set<string>(), texts = new Set<string>();
    if (prompts.prompts.length < 12) err('ontology/maps/prompts.json', `needs at least 12 prompts (has ${prompts.prompts.length})`);
    for (const p of prompts.prompts) {
      if (ids.has(p.id)) err('ontology/maps/prompts.json', `duplicate id ${p.id}`);
      if (texts.has(p.text)) err('ontology/maps/prompts.json', `duplicate text "${p.text}"`);
      ids.add(p.id); texts.add(p.text);
      if (p.intent && !intentIds.has(p.intent)) err('ontology/maps/prompts.json', `prompt ${p.id}: unknown intent "${p.intent}"`);
      for (const t of p.themes ?? []) if (!themeCodes.has(t)) err('ontology/maps/prompts.json', `prompt ${p.id}: unknown theme "${t}"`);
    }
  }

  const curated = need<{ version?: number; prompts: any[] }>('aeo-curated-queries.json');
  if (curated) {
    if (curated.prompts.length < 12) err('aeo-curated-queries.json', `needs at least 12 prompts (has ${curated.prompts.length})`);
    const axes = new Set(curated.prompts.map((p) => p.brandAxis));
    for (const a of ['branded', 'unbranded', 'competitor-seeded']) if (!axes.has(a)) warn('aeo-curated-queries.json', `no "${a}" prompts: the panel cannot measure that axis`);
    if (curated.version !== 2) err('aeo-curated-queries.json', 'version must be 2');
    const seen = new Set<string>();
    for (const p of curated.prompts) {
      if (seen.has(p.id)) err('aeo-curated-queries.json', `duplicate id ${p.id}`);
      seen.add(p.id);
      if (!['branded', 'unbranded', 'competitor-seeded'].includes(p.brandAxis)) err('aeo-curated-queries.json', `prompt ${p.id}: brandAxis must be branded | unbranded | competitor-seeded`);
      if (!['learn', 'compare', 'choose'].includes(p.journey)) err('aeo-curated-queries.json', `prompt ${p.id}: journey must be learn | compare | choose`);
      if (!['informational', 'commercial', 'transactional', 'navigational'].includes(p.intent)) err('aeo-curated-queries.json', `prompt ${p.id}: intent must be informational | commercial | transactional | navigational`);
      if (p.clusterId && !clusterIds.has(p.clusterId)) err('aeo-curated-queries.json', `prompt ${p.id}: unknown clusterId "${p.clusterId}"`);
    }
    const tracked = new Set((prompts?.prompts ?? []).map((p) => p.text));
    const missing = curated.prompts.filter((p) => !tracked.has(p.question)).length;
    if (prompts && missing) warn('aeo-curated-queries.json', `${missing} curated prompt(s) are not in ontology/maps/prompts.json`);
  }

  // Business type: a local business needs its address and phone; a store needs product pages to check.
  const cfg = SITES[id];
  if (cfg?.siteType === 'local') {
    const l = cfg.local;
    if (!l?.address || !l.city || !l.phone) err('site.config.ts', 'siteType "local" needs local.address, local.city and local.phone (as the business writes them)');
    else if (!l.mapsQueries?.length) warn('site.config.ts', 'local.mapsQueries is empty: map results will not be checked');
  } else if (cfg?.local) warn('site.config.ts', `local is set but siteType is "${cfg.siteType ?? 'website'}": local-presence will not run in the weekly suite`);
  if (cfg?.siteType === 'store') {
    const pages = readJson<{ pages: Array<{ canonical: string }> }>(resolve(dir, 'ontology/maps/pages.json'))?.pages ?? [];
    if (!productPageUrls(cfg.domain, cfg.store?.productPages, pages.map((p) => p.canonical)).length)
      err('site.config.ts', 'siteType "store" needs product pages: list them in store.productPages or add /products/ URLs to ontology/maps/pages.json');
    if (!cfg.store?.shoppingQueries?.length) warn('site.config.ts', 'store.shoppingQueries is empty: shopping results will not be checked');
  }

  for (const t of ['guides', 'comparisons', 'hub-article']) {
    for (const f of ['queue.json', 'done.json']) if (!existsSync(resolve(dir, 'queues', t, f))) warn(`queues/${t}/${f}`, 'missing (an empty [] is fine)');
  }
  return out;
}

export function printFindings(id: string, findings: Finding[]): boolean {
  const errors = findings.filter((f) => f.level === 'error');
  for (const f of findings) console.log(`  ${f.level === 'error' ? chalk.red('✗') : chalk.yellow('!')} ${chalk.dim(f.file)}  ${f.message}`);
  if (!findings.length) console.log(`  ${chalk.green('✓')} sites/${id}: all data files look right`);
  else console.log(`\n  ${errors.length} error(s), ${findings.length - errors.length} warning(s)`);
  return errors.length === 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = await yargs(hideBin(process.argv)).option('site', { type: 'string', demandOption: true }).strict().parse();
  console.log(`Validating sites/${argv.site}`);
  process.exit(printFindings(argv.site, verifySite(argv.site)) ? 0 : 1);
}
