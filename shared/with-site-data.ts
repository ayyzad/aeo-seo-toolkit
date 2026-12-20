/**
 * Runs one toolkit script with the site's run data synced through Neon around it (see shared/site-data.ts):
 *
 *   tsx shared/with-site-data.ts <script> [args…]
 *
 * Before: pulls the site's files from Neon (the one named by --site, or every site when none is named), so a fresh
 * clone or a cloud session starts with the whole history. After, whatever the script's exit code: pushes the files
 * it wrote, so nothing a paid pull bought stays only on this machine. The npm scripts that read or write run data
 * go through here; calling a script with `npx tsx` directly skips the sync.
 *
 * SITE_DATA=off runs the script on local files only. Without DATABASE_URL the script still runs, with a warning.
 * A file changed on both sides is left alone and named (`npm run data -- status` shows it); it never stops a run.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isConfigured, listSiteIds, pull, push, type SyncReport } from './site-data.js';

const [script, ...args] = process.argv.slice(2);
if (!script) {
  console.error('Usage: tsx shared/with-site-data.ts <script> [args…]');
  process.exit(2);
}

function sitesFromArgs(argv: string[]): string[] {
  const all = listSiteIds();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = a === '--site' ? argv[i + 1] : a.startsWith('--site=') ? a.slice('--site='.length) : null;
    if (v) return all.includes(v) ? [v] : [];
  }
  return all;
}

// The ledger and AEO tools take --env <file> (a worktree pointing at the main checkout's .env); use its DATABASE_URL too.
const envAt = args.indexOf('--env');
if (envAt > -1 && !process.env.DATABASE_URL && existsSync(args[envAt + 1] ?? '')) {
  const line = readFileSync(args[envAt + 1], 'utf-8').split('\n').find((l) => l.startsWith('DATABASE_URL='));
  if (line) process.env.DATABASE_URL = line.slice('DATABASE_URL='.length).trim().replace(/^["']|["']$/g, '');
}

const off = process.env.SITE_DATA === 'off';
const sites = sitesFromArgs(args);
const enabled = !off && isConfigured();
if (!off && !enabled) console.warn('site data: DATABASE_URL is not set, so this run reads and writes local files only (nothing is saved to Neon).');

function tell(verb: string, r: SyncReport) {
  if (r.wrote.length) console.error(`site data: ${verb} ${r.wrote.length} file(s) for ${r.site}`);
  if (r.conflicts.length) {
    console.error(`site data: ${r.conflicts.length} file(s) for ${r.site} changed both here and in Neon, left as they are:`);
    for (const c of r.conflicts.slice(0, 10)) console.error(`  ${c}`);
    console.error('  Run `npm run data -- status` and decide which copy to keep (pull or push with --force).');
  }
}

if (enabled) {
  try {
    for (const site of sites) tell('pulled', await pull(site));
  } catch (e) {
    console.error(`site data: could not read from Neon (${(e as Error).message}).`);
    console.error('Nothing was run. Fix the connection, or run with SITE_DATA=off to use local files only.');
    process.exit(1);
  }
}

const child = spawn(process.execPath, ['--import', 'tsx', script, ...args], { stdio: 'inherit' });
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig));
const code: number = await new Promise((done) => child.on('close', (c, signal) => done(c ?? (signal ? 1 : 0))));

if (enabled) {
  try {
    for (const site of sites) tell('saved', await push(site));
  } catch (e) {
    console.error(`site data: could not save this run's files to Neon (${(e as Error).message}).`);
    console.error('They are on this machine. Run `npm run data -- push` once the connection works.');
    process.exit(code || 1);
  }
}
process.exit(code);
