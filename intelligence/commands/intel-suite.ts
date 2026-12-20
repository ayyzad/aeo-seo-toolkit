#!/usr/bin/env tsx
/**
 * Intelligence suite runner — seed/report producers in order, then ontology
 * synthesis. Membership lives in `intelligence/suites.ts`.
 *
 * Usage:
 *   npm run intel:free
 *   npm run intel:search -- --site example-site
 *   npm run intel:market
 *   npm run intel:full
 *   npm run intel-suite -- --suite free --list
 *   npm run intel-suite -- --suite free --dry-run
 *   npm run intel-suite -- --suite free --only health,intelligence
 *   npm run intel:free -- --brief
 *
 * `npm run intelligence` is still synthesis-only. Never publishes.
 *
 * One failed producer does not abort the rest; the process exits 1 if anything
 * failed. Pass --fail-fast to stop at the first non-zero.
 */

import chalk from 'chalk';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { optional } from '../../shared/config.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';
import {
  deprecatedAliasOf,
  formatNpmCommand,
  npmArgsForStep,
  parseNameList,
  parseSuiteId,
  resolveSuite,
  SUITE_IDS,
  type ResolvedStep,
} from '../suites.js';

const { values: args } = parseArgs({
  options: {
    suite: { type: 'string' },
    site: { type: 'string' },
    list: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'fail-fast': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    only: { type: 'string' },
    skip: { type: 'string' },
    'reports-dir': { type: 'string' },
    brief: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
  strict: false,
});

if (args.help) {
  printHelp();
  process.exit(0);
}

const rawSuite = args.suite as string | undefined;
const suite = parseSuiteId(rawSuite);
if (!suite) {
  console.error(
    chalk.red(
      `Unknown or missing --suite "${rawSuite ?? ''}". Use ${SUITE_IDS.join(' | ')} (aliases: full → full-suite; free-plus → market, deprecated).`,
    ),
  );
  printHelp();
  process.exit(1);
}

const deprecatedTarget = deprecatedAliasOf(rawSuite);
if (deprecatedTarget) {
  console.warn(
    chalk.yellow(
      `Note: --suite ${String(rawSuite).trim().toLowerCase()} is deprecated; it now maps to ${deprecatedTarget}. Prefer --suite ${deprecatedTarget} (npm run intel:${deprecatedTarget === 'full-suite' ? 'full' : deprecatedTarget}).`,
    ),
  );
}

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const listOnly = Boolean(args.list);
const dryRun = Boolean(args['dry-run']);
const failFast = Boolean(args['fail-fast']);
const force = Boolean(args.force);
const only = parseNameList(args.only as string | undefined);
const skip = parseNameList(args.skip as string | undefined);
const reportsDir = (args['reports-dir'] as string | undefined) || optional('INTEL_REPORTS_DIR', '');
const withBrief = Boolean(args.brief);

type StepStatus = 'ran' | 'skipped' | 'failed';

interface StepResult {
  step: ResolvedStep;
  status: StepStatus;
  detail?: string;
}

function printHelp(): void {
  console.log(`
Intelligence suites — producers, then npm run intelligence (synthesis).

  npm run intel:free                 GSC/GA4 reporters + ontology (default cheap pass)
  npm run intel:search               free + search paid APIs (keyword-intel, ranks, serp-check)
  npm run intel:market               search + community/competitor APIs (reddit, competitor-content, ads-intel, social)
  npm run intel:full                 market + AEO monitor, hydrate, LLM propose, prospect --backlinks
  npm run intel:free-plus            deprecated alias of intel:market
  npm run intel-suite -- --suite free --list
  npm run intel-suite -- --suite free --dry-run
  npm run intel-suite -- --suite free --site example-site
  npm run intel:free -- --brief       run the paid Claude brief after successful synthesis

  --suite        free | search | market | full-suite
                 aliases: full → full-suite; free-plus → market (deprecated)
  --site         default example-site
  --list         print membership, do not run
  --dry-run      print the npm commands, do not run
  --fail-fast    abort on the first failed step (default: continue)
  --force        paid-intel cache bypass (reddit/competitor-content/ads-intel/social/keyword-intel/ranks/…)
  --only a,b     run only these scripts (others skipped)
  --skip a,b     skip these scripts
  --reports-dir  Copy step output and generated Markdown reports here (or set INTEL_REPORTS_DIR)
  --brief        Generate intel-brief.md from this run after all suite steps succeed (paid LLM)
`);
}

function costColor(cost: ResolvedStep['cost']): (s: string) => string {
  if (cost === 'llm') return chalk.magenta;
  if (cost === 'paid-api') return chalk.yellow;
  return chalk.green;
}

function printPlan(steps: ResolvedStep[]): void {
  const runnable = steps.filter((s) => !s.skipReason).length;
  console.log(chalk.bold(`\n=== Intel suite: ${suite} — ${siteId} ===`));
  console.log(chalk.dim(`${runnable} to run · ${steps.length - runnable} skipped · ${steps.length} listed\n`));
  for (const step of steps) {
    const band = costColor(step.cost)(step.cost.padEnd(9));
    if (step.skipReason) {
      console.log(`  ${chalk.dim('skip')}  ${band}  ${step.script.padEnd(20)}  ${chalk.dim(step.skipReason)}`);
      continue;
    }
    const extra = step.args.length ? ` ${step.args.join(' ')}` : '';
    console.log(`  ${chalk.cyan('run ')}  ${band}  ${step.script.padEnd(20)}  ${chalk.dim(step.why)}`);
    console.log(chalk.dim(`         $ npm run ${step.script} -- --site ${siteId}${extra}`));
  }
  if (withBrief) {
    console.log(chalk.magenta('  then  llm        intel-brief           Synthesize this run into a cited Markdown brief'));
  }
  console.log();
}

/**
 * Spawn one of our npm scripts with an argv array — same rule as produce.ts,
 * so a --site / --only value cannot become a shell command.
 */
function runStep(step: ResolvedStep): Promise<{ ok: boolean; detail: string; output: string }> {
  const npmArgs = npmArgsForStep(step, { siteId, force });
  console.log(chalk.dim(`\n$ ${formatNpmCommand(npmArgs)}\n`));
  return new Promise((resolve) => {
    const chunks: string[] = [];
    const child = spawn('npm', npmArgs, { stdio: ['inherit', 'pipe', 'pipe'] });
    child.stdout.on('data', (chunk: Buffer) => {
      const value = chunk.toString();
      chunks.push(value);
      process.stdout.write(value);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      const value = chunk.toString();
      chunks.push(value);
      process.stderr.write(value);
    });
    child.on('error', (error) => resolve({ ok: false, detail: error.message, output: chunks.join('') }));
    child.on('close', (code, signal) => {
      resolve({
        ok: code === 0,
        detail: code === 0 ? 'ok' : `exit ${code ?? `signal ${signal ?? 'unknown'}`}`,
        output: chunks.join(''),
      });
    });
  });
}

function copyNewReports(siteDir: string, runDir: string, startedAt: number): string[] {
  const copied: string[] = [];
  for (const folder of ['research', 'aeo-reports', 'ontology/derived']) {
    const sourceRoot = join(siteDir, folder);
    if (!existsSync(sourceRoot)) continue;
    const visit = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const source = join(dir, entry.name);
        if (entry.isDirectory()) {
          visit(source);
        } else if (entry.isFile() && (entry.name.endsWith('.md') || /^backend-clean-campaigns-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.sql$/.test(entry.name)) && statSync(source).mtimeMs >= startedAt) {
          const name = relative(siteDir, source);
          const target = join(runDir, 'reports', name);
          mkdirSync(join(target, '..'), { recursive: true });
          copyFileSync(source, target);
          copied.push(name);
        }
      }
    };
    visit(sourceRoot);
  }
  return copied.sort();
}

function printSummary(results: StepResult[]): void {
  const ran = results.filter((r) => r.status === 'ran');
  const failed = results.filter((r) => r.status === 'failed');
  const skipped = results.filter((r) => r.status === 'skipped');

  console.log(chalk.bold(`\n=== Suite ${suite} summary — ${siteId} ===\n`));
  for (const r of results) {
    if (r.status === 'ran') {
      console.log(`  ${chalk.green('ran    ')}  ${r.step.script}`);
    } else if (r.status === 'failed') {
      console.log(`  ${chalk.red('failed ')}  ${r.step.script}  ${chalk.dim(r.detail ?? '')}`);
    } else {
      console.log(`  ${chalk.dim('skipped')}  ${r.step.script}  ${chalk.dim(r.detail ?? r.step.skipReason ?? '')}`);
    }
  }
  console.log(
    chalk.bold(
      `\n  ran ${ran.length}  failed ${failed.length}  skipped ${skipped.length}  (of ${results.length})\n`,
    ),
  );
  if (failed.length) {
    console.log(chalk.yellow('  Ontology synthesis ran on whatever seeds succeeded. Re-run failed steps, then `npm run intelligence`.\n'));
  }
}

async function main(): Promise<void> {
  if (!suite) throw new Error('Missing suite');
  const startedAt = Date.now();
  const site = getSite(siteId);
  const steps = resolveSuite(suite, {
    aeoEnabled: site.aeoEnabled,
    siteType: site.siteType,
    only: only.length ? only : undefined,
    skip: skip.length ? skip : undefined,
  });

  printPlan(steps);

  if (listOnly || dryRun) {
    if (dryRun && !listOnly) {
      console.log(chalk.dim('Dry-run — nothing spawned.\n'));
    }
    return;
  }

  if (reportsDir && !isAbsolute(reportsDir)) {
    throw new Error(`--reports-dir / INTEL_REPORTS_DIR must be an absolute path: ${reportsDir}`);
  }
  if (withBrief && !reportsDir) {
    throw new Error('--brief requires INTEL_REPORTS_DIR or --reports-dir so it can read this run’s reports.');
  }
  const runDir = reportsDir
    ? join(reportsDir, site.id, new Date(startedAt).toISOString().replace(/[:.]/g, '-'))
    : undefined;
  if (runDir) mkdirSync(join(runDir, 'steps'), { recursive: true });

  const results: StepResult[] = [];
  for (const [i, step] of steps.entries()) {
    console.log(chalk.cyan.bold(`\n[${i + 1}/${steps.length}] ${step.script}`));
    if (step.skipReason) {
      console.log(chalk.dim(`  skip: ${step.skipReason}`));
      results.push({ step, status: 'skipped', detail: step.skipReason });
      continue;
    }

    const { ok, detail, output } = await runStep(step);
    if (runDir) {
      const name = `${String(i + 1).padStart(2, '0')}-${step.script}.txt`;
      writeFileSync(join(runDir, 'steps', name), output);
    }
    if (ok) {
      results.push({ step, status: 'ran', detail });
      continue;
    }

    results.push({ step, status: 'failed', detail });
    console.log(chalk.yellow(`  (step failed — ${step.script} ${detail})`));
    if (failFast) {
      console.log(chalk.red('\n--fail-fast: stopping.\n'));
      for (const rest of steps.slice(i + 1)) {
        results.push({ step: rest, status: 'skipped', detail: '--fail-fast' });
      }
      break;
    }
    console.log(chalk.yellow('  continuing with the next step'));
  }

  if (runDir) {
    const copied = copyNewReports(getSiteDir(site.id), runDir, startedAt);
    const lines = [
      `# ${site.displayName} intelligence reports`,
      '',
      `Suite: ${suite}`,
      `Started: ${new Date(startedAt).toISOString()}`,
      `Steps: ${results.filter((r) => r.status === 'ran').length} ran, ${results.filter((r) => r.status === 'failed').length} failed, ${results.filter((r) => r.status === 'skipped').length} skipped`,
      '',
      'Terminal reports are in `steps/`. Generated reports and their dated backend queries are in `reports/`.',
      '',
      ...copied.map((name) => `- reports/${name}`),
      '',
    ];
    writeFileSync(join(runDir, 'README.md'), lines.join('\n'));
    writeFileSync(join(runDir, 'manifest.json'), JSON.stringify({
      schemaVersion: 1,
      siteId: site.id,
      suite,
      startedAt: new Date(startedAt).toISOString(),
      completedAt: new Date().toISOString(),
      steps: results.map((result) => ({ script: result.step.script, status: result.status, detail: result.detail })),
      reports: copied,
    }, null, 2) + '\n');
    console.log(chalk.green(`\nReport copies: ${runDir} (${copied.length} Markdown files, ${results.filter((r) => r.status !== 'skipped').length} step logs)`));
  }

  printSummary(results);
  if (results.some((r) => r.status === 'failed')) {
    if (withBrief) console.log(chalk.yellow('Brief skipped because a suite step failed.'));
    process.exit(1);
  }
  if (withBrief && runDir) {
    console.log(chalk.magenta.bold('\n[brief] intel-brief'));
    const briefStep: ResolvedStep = {
      script: 'intel-brief',
      cost: 'llm',
      why: 'Claude synthesis of this run',
      args: ['--run-dir', runDir],
      acceptsForce: false,
      requiresAeo: false,
      requiresEnv: [],
    };
    const result = await runStep(briefStep);
    if (!result.ok) throw new Error(`intel-brief failed (${result.detail})`);
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(chalk.red(`Fatal: ${message}`));
  process.exit(1);
});
