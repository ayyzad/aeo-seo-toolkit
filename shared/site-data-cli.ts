/**
 * npm run data -- status|pull|push [--site <id> | --all] [--force]
 * npm run data -- export --site <id> [--out <dir>] [--format json|md]   (also: npm run export -- …)
 *
 * status/pull/push move run data between this machine and Neon (shared/site-data.ts). `push` is also the one-time
 * import of files that were committed to git before Neon held them.
 *
 * export writes what Neon holds for a site into a local folder, to read or keep: the ledger, its track record and
 * every run-data file (gzipped files unpacked). --format md writes the ledger and the track record as Markdown
 * instead of JSON; data files keep their own format either way. Default folder: output/data-export/<site>-<date>/.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { isConfigured, ledgerMarkdown, listSiteIds, pull, push, readRemoteFiles, remoteFiles, status } from './site-data.js';
import { loadLearnings, loadLearningsMarkdown, loadLedger } from '../decisions/ledger/store.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    site: { type: 'string' },
    all: { type: 'boolean' },
    force: { type: 'boolean' },
    out: { type: 'string' },
    format: { type: 'string', default: 'json' },
  },
});
const command = positionals[0];
const usage = 'Usage: npm run data -- status|pull|push [--site <id> | --all] [--force]\n       npm run data -- export --site <id> [--out <dir>] [--format json|md]';
if (!['status', 'pull', 'push', 'export'].includes(command ?? '')) {
  console.error(usage);
  process.exit(2);
}
if (values.site && !listSiteIds().includes(values.site)) {
  console.error(`Unknown site "${values.site}". Sites: ${listSiteIds().join(', ')}`);
  process.exit(2);
}
if (!isConfigured()) {
  console.error('DATABASE_URL is not set (.env or the environment). It is the Neon database the ledger uses: see docs/neon.md.');
  process.exit(1);
}
const sites = values.site ? [values.site] : listSiteIds();

async function exportSite(site: string) {
  const format = values.format === 'md' ? 'md' : 'json';
  const out = resolve(values.out ?? join('output', 'data-export', `${site}-${new Date().toISOString().slice(0, 10)}`));
  mkdirSync(out, { recursive: true });

  const ledger = await loadLedger(site);
  const learnings = await loadLearnings(site);
  if (format === 'json') {
    writeFileSync(join(out, 'ledger.json'), JSON.stringify(ledger, null, 2) + '\n');
    if (learnings) writeFileSync(join(out, 'learnings.json'), JSON.stringify(learnings, null, 2) + '\n');
  } else {
    writeFileSync(join(out, 'ledger.md'), ledgerMarkdown(site, ledger.actions));
    const md = await loadLearningsMarkdown(site);
    if (md) writeFileSync(join(out, 'learnings.md'), md);
  }

  const heads = await remoteFiles(site);
  const files = await readRemoteFiles(site, [...heads.keys()]);
  for (const [rel, bytes] of files) {
    const unpacked = rel.endsWith('.gz') ? gunzipSync(bytes) : bytes;
    const target = join(out, 'data', rel.endsWith('.gz') ? rel.slice(0, -3) : rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, unpacked);
  }
  // A site with no run data yet still gets data/index.md ("0 files"), so the folder must exist.
  mkdirSync(join(out, 'data'), { recursive: true });
  const index = [...heads].sort(([a], [b]) => a.localeCompare(b)).map(([p, h]) => `| ${p} | ${(h.size / 1024).toFixed(0)} KB | ${h.updatedAt?.slice(0, 10) ?? ''} | ${h.updatedBy ?? ''} |`);
  writeFileSync(
    join(out, 'data', 'index.md'),
    [`# Run data: ${site}`, '', `${heads.size} files in Neon.`, '', '| file | size | saved | by |', '|---|---|---|---|', ...index, ''].join('\n'),
  );
  console.log(`${site}: ${ledger.actions.length} actions and ${files.size} data files → ${out}`);
}

let problems = 0;
for (const site of sites) {
  if (command === 'export') {
    await exportSite(site);
    continue;
  }
  if (command === 'status') {
    const s = await status(site);
    console.log(
      `${site}: Neon has ${s.neonFiles} files (${s.neonMB} MB). Same ${s.same}; to pull ${s.toPull + s.onlyInNeon}; to push ${s.toPush + s.onlyHere}; changed on both sides ${s.conflict}.`,
    );
    for (const c of s.conflicts) console.log(`  both changed: ${c}`);
    if (s.conflict) problems++;
    continue;
  }
  const r = command === 'pull' ? await pull(site, { force: values.force }) : await push(site, { force: values.force });
  console.log(`${site}: ${command === 'pull' ? 'pulled' : 'pushed'} ${r.wrote.length}, already the same ${r.unchanged}, changed on both sides ${r.conflicts.length}`);
  for (const c of r.conflicts) console.log(`  both changed (left alone; --force to ${command === 'pull' ? 'take Neon’s' : 'keep this machine’s'}): ${c}`);
  if (r.conflicts.length) problems++;
}
process.exit(problems ? 1 : 0);
