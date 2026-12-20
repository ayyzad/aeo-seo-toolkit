/**
 * Local presence: does the business show the same name, address and phone everywhere it controls?
 *
 * Free: fetches the site's own pages and checks them.
 * Map results (the local pack for each local.mapsQueries entry, through Firecrawl: 10 credits a query) cost credits;
 * --free skips them and the snapshot records them as null.
 * Writes sites/<site>/local-snapshots/<date>.json and latest.json (the ontology seed), then `npm run intelligence`
 * turns the findings into ranked actions.
 *
 * Usage:
 *   npm run local-presence -- --site <id>
 *   npm run local-presence -- --site <id> --json      # print the snapshot, write nothing
 *   npm run local-presence -- --site <id> --dry-run   # print the paid calls and their credits, run nothing
 *   npm run local-presence -- --site <id> --free      # own pages only, no credits
 */
import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';
import { buildLocalSnapshot, mapPackPlan, collectMapPack, mapPageUrls, writeSnapshot } from '../presence-lib.js';

const { values: args } = parseArgs({
  options: { site: { type: 'string' }, json: { type: 'boolean', default: false }, free: { type: 'boolean', default: false }, 'dry-run': { type: 'boolean', default: false } },
  strict: false,
});
const siteId = (args.site as string) || DEFAULT_SITE_ID;

async function main() {
  const site = getSite(siteId);
  const siteDir = getSiteDir(siteId);
  const plan = mapPackPlan(site, Boolean(args.free));
  if (args['dry-run']) {
    console.log(chalk.bold('Dry run: nothing fetched, nothing written.'));
    console.log(plan.calls.length ? `${plan.calls.length} paid calls, about ${plan.credits} Firecrawl credits${plan.skip ? ` (would be skipped: ${plan.skip})` : ''}` : `No paid calls (${plan.skip}).`);
    for (const c of plan.calls) console.log(chalk.dim(`  ${c.provider}/${c.capability}  ${String(c.options?.query ?? '')}`));
    return;
  }
  if (plan.skip && plan.calls.length) console.log(chalk.dim(`Skipping map results: ${plan.skip}.`));
  else if (!plan.skip) console.log(chalk.dim(`Collecting map results: ${plan.calls.length} calls, about ${plan.credits} Firecrawl credits.`));
  const paid = plan.skip ? null : await collectMapPack(site, plan);
  const snap = await buildLocalSnapshot({ site, mapPages: mapPageUrls(siteDir), mapPack: paid });
  if (args.json) {
    console.log(JSON.stringify(snap, null, 2));
    return;
  }
  report(snap as any);
  const { dated, promoted } = writeSnapshot(resolve(siteDir, 'local-snapshots'), snap);
  console.log(chalk.dim(`\nWrote ${dated}`));
  if (!promoted) console.log(chalk.yellow('No page loaded, so latest.json was left as it was. Check the domain and your network, then run again.'));
  else console.log(chalk.dim('Next: npm run intelligence -- --site ' + siteId));
}

function report(snap: import('../../shared/local/types.js').LocalSnapshot) {
  const { expected } = snap;
  console.log(chalk.bold(`\nLocal presence: ${expected.name}, ${expected.address}, ${expected.city}, ${expected.phone}\n`));
  for (const p of snap.pages) {
    if (!p.status || p.status >= 400) {
      console.log(`${chalk.red('✗')} ${p.url}  ${chalk.red(p.status ? `HTTP ${p.status}` : 'could not load')}`);
      continue;
    }
    const gaps = [!p.showsName && 'name', !p.showsAddress && 'address', !p.showsPhone && 'phone'].filter(Boolean);
    const notes = [
      gaps.length ? `missing ${gaps.join(', ')}` : '',
      p.otherPhones.length ? `other numbers: ${p.otherPhones.join(', ')}` : '',
      p.schema === 'missing' ? 'no LocalBusiness markup' : p.schema === 'differs' ? `markup differs (${p.schemaDiffers.join('; ')})` : '',
    ].filter(Boolean);
    console.log(`${notes.length ? chalk.yellow('!') : chalk.green('✓')} ${p.url}${notes.length ? '  ' + notes.join(' | ') : ''}`);
  }
  if (snap.mapPack === null) console.log(chalk.dim('\nMap results: not collected (they come through Firecrawl).'));
}

main().catch((e) => {
  console.error(chalk.red(e instanceof Error ? e.message : String(e)));
  process.exit(1);
});
