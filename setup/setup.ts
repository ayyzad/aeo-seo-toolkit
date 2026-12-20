import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import chalk from 'chalk';
import { confirm, input } from '@inquirer/prompts';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { detectAgent, runAgent, setupPrompt } from './agent.js';
import { ROOT, SITE_ID_RE, npmRun, siteDir, slugifyId, tsxRun } from './lib.js';
import { inferBrand } from './infer.js';
import { optional } from '../shared/config.js';
import { copyExampleTemplates, scaffoldSite } from './scaffold.js';
import { printFindings, verifySite } from './verify.js';

/**
 * npm run setup: add a site and let a coding agent build its data.
 *   1. check the keys (npm run doctor) and the database (db-init, idempotent)
 *   2. one question, the domain -> brand name and description read off the home page -> scaffold sites/<id>/
 *   3. hand setup/AGENT-SETUP.md to Claude Code or Codex, which researches the site and writes the
 *      brand kit, knowledge base, topic clusters, ontology maps and the AEO question panel
 *   4. validate the files, then (optionally) run the first scan and build the ontology
 */
const argv = await yargs(hideBin(process.argv))
  .option('site', { type: 'string', describe: 'site id (default: from the domain)' })
  .option('domain', { type: 'string', describe: 'the site\'s domain (skip the question)' })
  .option('agent', { type: 'string', choices: ['claude', 'codex'], describe: 'which coding agent to use (default: first one found)' })
  .option('resume', { type: 'boolean', default: false, describe: 'the site is already scaffolded: run the agent + verify + scan again' })
  .option('skip-agent', { type: 'boolean', default: false, describe: 'scaffold only; fill the files yourself' })
  .option('scaffold-only', { type: 'boolean', default: false, describe: 'for a coding agent running setup itself (SETUP.md): create sites/<id>/ from --domain and stop. No questions, no agent, no scan' })
  .option('yes', { alias: 'y', type: 'boolean', default: false, describe: 'accept defaults, no confirmations' })
  .strict().parse();

const step = (n: number, t: string) => console.log(`\n${chalk.bold(`${n}.`)} ${chalk.bold(t)}`);

console.log(chalk.bold('\nAEO + SEO toolkit setup\n'));

// 1. Keys and the database
step(1, 'Checking your keys and the database');
const envFile = resolve(ROOT, '.env');
if (!existsSync(envFile) && !process.env.DATABASE_URL) {
  console.log(`  ${chalk.yellow('!')} no .env file. Locally: ${chalk.cyan('cp .env.example .env')} and fill in your keys. In a cloud session, set them as environment secrets.`);
}
if (npmRun('doctor') !== 0) {
  console.log(chalk.yellow('\n  doctor reported problems. Required keys must be set; optional ones just switch features off.'));
  if (!argv.yes && !argv['scaffold-only'] && !(await confirm({ message: 'Continue anyway?', default: false }))) process.exit(1);
}
// optional() loads .env (and .env.local) into the environment first; shell exports and cloud secrets win.
const hasKey = (name: string) => Boolean(optional(name, ''));
if (!hasKey('DATABASE_URL')) {
  console.log(`  ${chalk.red('✗')} DATABASE_URL is not set. The ledger and every scan result live in a Postgres database (Neon's free tier is enough).`);
  console.log(`    Create one (${chalk.cyan('npx neonctl auth')}, then ${chalk.cyan('npx neonctl projects create')}), put its connection string in .env as DATABASE_URL, and run this again. See docs/neon.md.`);
  process.exit(1);
}
if (tsxRun('decisions/ledger/ledger.mjs', ['db-init']) !== 0) {
  console.log(chalk.red('  could not apply the database schema; check DATABASE_URL (npm run doctor).'));
  process.exit(1);
}

// 2. Site
step(2, argv.resume ? 'Using the existing site' : 'Which site?');
let id = argv.site ?? '';
if (argv.resume) {
  if (!id || !existsSync(siteDir(id))) { console.log(chalk.red('  --resume needs --site <id> of a scaffolded site')); process.exit(1); }
} else {
  if (argv['scaffold-only'] && !argv.domain) { console.log(chalk.red('  --scaffold-only needs --domain <domain>')); process.exit(1); }
  const domain = (argv.domain ?? (await input({ message: 'Domain (no https://)', validate: (v) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(v.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '')) || 'e.g. example.com' })))
    .trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
  console.log(chalk.dim(`  reading https://${domain}/ for the brand name and a one-line description…`));
  const { brandName, about, from } = await inferBrand(domain);
  console.log(`  brand: ${chalk.cyan(brandName)}${from === 'domain' ? chalk.dim(' (from the domain: the home page could not be read)') : ''}`);
  console.log(`  about: ${chalk.cyan(about)}`);
  console.log(chalk.dim('  The setup agent checks both against the site; you confirm them in the facts review.'));
  id = argv.site ?? slugifyId(domain.split('.')[0] ?? domain);
  if (!SITE_ID_RE.test(id)) { console.log(chalk.red(`  "${id}" is not a valid site id (lowercase letters, digits, dashes); pass --site <id>`)); process.exit(1); }
  if (existsSync(siteDir(id))) { console.log(chalk.red(`  sites/${id} already exists: pass --resume --site ${id}, or another --site <id>`)); process.exit(1); }
  // Articles are Markdown files by default; a Sanity output is a later switch in site.config.ts (see README).
  scaffoldSite({ id, brandName, domain, about, output: 'markdown', brandTerms: [...new Set([brandName.toLowerCase(), domain.split('.')[0]!])] });
  copyExampleTemplates(id);
  console.log(`  ${chalk.green('✓')} created sites/${id}/ and registered it in sites/index.ts`);
  if (argv['scaffold-only']) {
    console.log(`\n  Next: follow setup/AGENT-SETUP.md for site "${id}", then npm run validate-site -- --site ${id}`);
    process.exit(0);
  }
}

// 3. Agent
if (!argv['skip-agent']) {
  step(3, 'Handing the research to your coding agent');
  const agent = detectAgent(argv.agent);
  if (!agent) {
    console.log(`  ${chalk.yellow('!')} neither "claude" (Claude Code) nor "codex" is on your PATH.`);
    console.log(`  Open this repo in any coding agent and tell it:\n\n    ${chalk.cyan(`Read setup/AGENT-SETUP.md and set up the site "${id}". Then run npm run validate-site -- --site ${id}`)}\n`);
  } else {
    console.log(`  using ${chalk.cyan(agent)}; it will research ${id}, write the data files and validate them. This takes a few minutes.\n`);
    const code = runAgent(agent, setupPrompt(id));
    if (code !== 0) console.log(chalk.yellow(`\n  the agent exited with code ${code}; checking what it wrote anyway`));
  }
}

// 4. Verify
step(4, 'Validating the site data');
const ok = printFindings(id, verifySite(id));
if (!ok) {
  console.log(`\n  Fix the errors above (or re-run ${chalk.cyan(`npm run setup -- --resume --site ${id}`)}), then continue with step 5 by hand.`);
  process.exit(1);
}

// 5. First scan
const viaFirecrawl = hasKey('FIRECRAWL_API_KEY');
step(5, 'First scan');
console.log(`  The first scan asks the AI assistants every question in the panel (about 5 Firecrawl credits per answer, or a few dollars of direct API calls),\n  analyses the answers, builds the ontology and writes the first decisions and action ledger.`);
if (argv.yes || (await confirm({ message: 'Run the first scan now?', default: true }))) {
  const run = (script: string, args: string[] = []) => { console.log(chalk.dim(`\n  $ npm run ${script} -- ${args.join(' ')}`)); return npmRun(script, args); };
  // collect the answers -> analyse them (checks claims against your facts) -> ontology + decisions -> ledger.
  // With a Firecrawl key, aeo-analyze collects the consumer-app answers itself; without one it reads an aeo-monitor scan.
  if ((viaFirecrawl || run('aeo-monitor', ['--site', id]) === 0) && run('aeo-analyze', ['--site', id]) === 0) {
    run('intelligence', ['--site', id]);
    run('ledger', ['sync-ontology', '--site', id]);
    console.log(`\n  ${chalk.green('Done.')} Decisions: sites/${id}/ontology/derived/decisions.md. Actions: ${chalk.cyan(`npm run ledger -- list --site ${id}`)}`);
  } else {
    console.log(chalk.yellow('\n  The scan or the analysis did not finish. Fix the error above, then run the same steps by hand (see README).'));
  }
} else {
  console.log(`\n  Later: ${[...(viaFirecrawl ? [] : ['aeo-monitor']), 'aeo-analyze', 'intelligence'].map((c) => chalk.cyan(`npm run ${c} -- --site ${id}`)).join(', then ')}, then ${chalk.cyan(`npm run ledger -- sync-ontology --site ${id}`)}.`);
}
