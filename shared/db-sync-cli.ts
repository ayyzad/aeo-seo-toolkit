/**
 * npm run db-sync -- pull|push|status [--site <id> | --all] [--force]
 * Moves data/<site>.db between this machine and Neon. See shared/db-sync.ts.
 */
import { parseArgs } from 'node:util';
import { listSites } from './sites/registry.js';
import { pull, push, status } from './db-sync.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { site: { type: 'string' }, all: { type: 'boolean' }, force: { type: 'boolean' } },
});
const command = positionals[0];
if (!['pull', 'push', 'status'].includes(command ?? '')) {
  console.error('Usage: npm run db-sync -- pull|push|status [--site <id> | --all] [--force]');
  process.exit(2);
}
const sites = values.all || !values.site ? listSites() : [values.site];

let refused = 0;
for (const site of sites) {
  if (command === 'status') {
    const s = await status(site);
    console.log(`${site}: local ${s.local}; Neon ${s.neon}; ${s.inSync ? 'in sync' : 'NOT in sync'}`);
    continue;
  }
  const r = command === 'pull' ? await pull(site, { force: values.force }) : await push(site, { force: values.force });
  if (r.action === 'refused') refused++;
  const what = { none: 'nothing to do', pulled: `pulled version ${r.version}`, pushed: `pushed version ${r.version}`, refused: 'REFUSED' }[r.action];
  console.log(`${site}: ${what} (${r.reason})${r.backup ? `; the old file is ${r.backup}` : ''}`);
}
process.exit(refused ? 1 : 0);
