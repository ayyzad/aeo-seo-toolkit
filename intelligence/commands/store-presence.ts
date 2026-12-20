/**
 * Store presence: do the product pages carry the schema.org Product data shopping results read?
 *
 * Free: fetches the site's own pages and checks them.
 * Shopping results (the product cards for each store.shoppingQueries entry, through Firecrawl: 5 credits a query) cost credits;
 * --free skips them and the snapshot records them as null.
 * Writes sites/<site>/store-snapshots/<date>.json and latest.json (the ontology seed), then `npm run intelligence`
 * turns the findings into ranked actions.
 *
 * Usage:
 *   npm run store-presence -- --site <id>
 *   npm run store-presence -- --site <id> --json      # print the snapshot, write nothing
 *   npm run store-presence -- --site <id> --dry-run   # print the paid calls and their credits, run nothing
 *   npm run store-presence -- --site <id> --free      # own pages only, no credits
 */
import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';
import { buildStoreSnapshot, shoppingPlan, collectShopping, mapPageUrls, writeSnapshot } from '../presence-lib.js';
import { ISSUE_TEXT } from '../../shared/store/product.js';
import { loadOntologyMaps } from '../../ontology/maps.js';

const { values: args } = parseArgs({
  options: { site: { type: 'string' }, json: { type: 'boolean', default: false }, free: { type: 'boolean', default: false }, 'dry-run': { type: 'boolean', default: false } },
  strict: false,
});
const siteId = (args.site as string) || DEFAULT_SITE_ID;

async function main() {
  const site = getSite(siteId);
  const siteDir = getSiteDir(siteId);
  const plan = shoppingPlan(site, Boolean(args.free));
  if (args['dry-run']) {
    console.log(chalk.bold('Dry run: nothing fetched, nothing written.'));
    console.log(plan.calls.length ? `${plan.calls.length} paid calls, about ${plan.credits} Firecrawl credits${plan.skip ? ` (would be skipped: ${plan.skip})` : ''}` : `No paid calls (${plan.skip}).`);
    for (const c of plan.calls) console.log(chalk.dim(`  ${c.provider}/${c.capability}  ${String(c.options?.query ?? '')}`));
    return;
  }
  if (plan.skip && plan.calls.length) console.log(chalk.dim(`Skipping shopping results: ${plan.skip}.`));
  else if (!plan.skip) console.log(chalk.dim(`Collecting shopping results: ${plan.calls.length} calls, about ${plan.credits} Firecrawl credits.`));
  const paid = plan.skip ? null : await collectShopping(site, plan, ownNames(siteId, site));
  const snap = await buildStoreSnapshot({ site, mapPages: mapPageUrls(siteDir), shopping: paid });
  if (args.json) {
    console.log(JSON.stringify(snap, null, 2));
    return;
  }
  report(snap as any);
  const { dated, promoted } = writeSnapshot(resolve(siteDir, 'store-snapshots'), snap);
  console.log(chalk.dim(`\nWrote ${dated}`));
  if (!promoted) console.log(chalk.yellow('No page loaded, so latest.json was left as it was. Check the domain and your network, then run again.'));
  else console.log(chalk.dim('Next: npm run intelligence -- --site ' + siteId));
}

function report(snap: import('../../shared/store/types.js').StoreSnapshot) {
  console.log(chalk.bold(`\nStore presence: ${snap.pages.length} product pages\n`));
  for (const p of snap.pages) {
    if (!p.status || p.status >= 400) {
      console.log(`${chalk.red('✗')} ${p.url}  ${chalk.red(p.status ? `HTTP ${p.status}` : 'could not load')}`);
      continue;
    }
    const label = p.name ? `${p.name} (${p.url})` : p.url;
    if (!p.issues.length) console.log(`${chalk.green('✓')} ${label}  ${[p.price, p.currency, p.availability].filter(Boolean).join(' ')}`);
    else console.log(`${chalk.yellow('!')} ${label}  ${p.issues.map((i) => ISSUE_TEXT[i]).join(' | ')}`);
  }
  if (snap.shopping === null) console.log(chalk.dim('\nShopping results: not collected (they come through Firecrawl).'));
}

main().catch((e) => {
  console.error(chalk.red(e instanceof Error ? e.message : String(e)));
  process.exit(1);
});

/** The names the store sells under: its display name, plus the own brand's name and aliases in brands.json. */
function ownNames(id: string, site: { displayName: string }): string[] {
  const own = loadOntologyMaps(id).brands.find((b) => b.role === 'own');
  return [...new Set([site.displayName, ...(own ? [own.name, ...own.aliases] : [])])];
}
