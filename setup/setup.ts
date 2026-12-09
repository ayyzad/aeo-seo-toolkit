import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import chalk from 'chalk';
import { confirm, input, select } from '@inquirer/prompts';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { detectAgent, runAgent, setupPrompt } from './agent.js';
import { ROOT, SITE_ID_RE, npmRun, siteDir, slugifyId } from './lib.js';
import { copyExampleTemplates, scaffoldSite } from './scaffold.js';
import { printFindings, verifySite } from './verify.js';

/**
 * npm run setup: add a site and let a coding agent build its data.
 *   1. check .env (npm run doctor)
 *   2. a few questions -> scaffold sites/<id>/ and register it
 *   3. hand setup/AGENT-SETUP.md to Claude Code or Codex, which researches the site and writes the
 *      brand kit, knowledge base, topic clusters, ontology maps and the AEO question panel
 *   4. validate the files, then (optionally) run the first scan and build the ontology
 */
const argv = await yargs(hideBin(process.argv))
  .option('site', { type: 'string', describe: 'site id (skip the question)' })
  .option('agent', { type: 'string', choices: ['claude', 'codex'], describe: 'which coding agent to use (default: first one found)' })
  .option('resume', { type: 'boolean', default: false, describe: 'the site is already scaffolded: run the agent + verify + scan again' })
  .option('skip-agent', { type: 'boolean', default: false, describe: 'scaffold only; fill the files yourself' })
  .option('yes', { alias: 'y', type: 'boolean', default: false, describe: 'accept defaults, no confirmations' })
  .strict().parse();

const step = (n: number, t: string) => console.log(`\n${chalk.bold(`${n}.`)} ${chalk.bold(t)}`);

console.log(chalk.bold('\nAEO + SEO toolkit setup\n'));

// 1. Environment
step(1, 'Checking your .env');
if (!existsSync(resolve(ROOT, '.env'))) {
  console.log(`  ${chalk.red('✗')} no .env file. Run ${chalk.cyan('cp .env.example .env')}, fill in your keys, then run this again.`);
  process.exit(1);
}
if (npmRun('doctor') !== 0) {
  console.log(chalk.yellow('\n  doctor reported problems. Required keys must be set; optional ones just switch features off.'));
  if (!argv.yes && !(await confirm({ message: 'Continue anyway?', default: false }))) process.exit(1);
}

// 2. Site
step(2, argv.resume ? 'Using the existing site' : 'Tell me about the site');
let id = argv.site ?? '';
if (argv.resume) {
  if (!id || !existsSync(siteDir(id))) { console.log(chalk.red('  --resume needs --site <id> of a scaffolded site')); process.exit(1); }
} else {
  const brandName = await input({ message: 'Brand name', validate: (v) => v.trim().length > 0 || 'required' });
  const domain = (await input({ message: 'Domain (no https://)', validate: (v) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(v.trim()) || 'e.g. example.com' })).trim().toLowerCase();
  const about = await input({ message: 'One sentence: what does the business do, and for whom?', validate: (v) => v.trim().length > 20 || 'a full sentence please' });
  id = argv.site ?? slugifyId(await input({ message: 'Site id (folder name)', default: slugifyId(brandName) }));
  if (!SITE_ID_RE.test(id)) { console.log(chalk.red(`  "${id}" is not a valid site id (lowercase letters, digits, dashes)`)); process.exit(1); }
  const output = await select({
    message: 'Where should published articles go?',
    choices: [
      { name: 'Markdown files (sites/<id>/content). No CMS needed.', value: 'markdown' as const },
      { name: 'Sanity dataset (needs a project id, dataset and write token in .env)', value: 'sanity' as const },
    ],
  });
  scaffoldSite({ id, brandName: brandName.trim(), domain, about: about.trim(), output, brandTerms: [brandName.trim().toLowerCase(), domain.split('.')[0]] });
  copyExampleTemplates(id);
  console.log(`  ${chalk.green('✓')} created sites/${id}/ and registered it in sites/index.ts`);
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
const hasKey = (name: string) => Boolean(process.env[name]) || new RegExp(`^${name}=\\S`, 'm').test(readFileSync(resolve(ROOT, '.env'), 'utf8'));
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
