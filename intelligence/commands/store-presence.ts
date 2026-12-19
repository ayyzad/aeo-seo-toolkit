/**
 * Store presence: do the product pages carry the schema.org Product data shopping results read?
 *
 * Free: fetches the site's own pages and checks them. Shopping results (for each shoppingQueries entry) come through
 * Firecrawl and are not collected yet; the snapshot records them as null.
 * Writes sites/<site>/store-snapshots/<date>.json and latest.json (the ontology seed), then `npm run intelligence`
 * turns the findings into ranked actions.
 *
 * Usage:
 *   npm run store-presence -- --site <id>
 *   npm run store-presence -- --site <id> --json   # print the snapshot, write nothing
 */
import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';
import { buildStoreSnapshot, mapPageUrls, writeSnapshot } from '../presence-lib.js';
import { ISSUE_TEXT } from '../../shared/store/product.js';

const { values: args } = parseArgs({
  options: { site: { type: 'string' }, json: { type: 'boolean', default: false } },
  strict: false,
});
const siteId = (args.site as string) || DEFAULT_SITE_ID;

async function main() {
  const site = getSite(siteId);
  const siteDir = getSiteDir(siteId);
  const snap = await buildStoreSnapshot({ site, mapPages: mapPageUrls(siteDir) });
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
