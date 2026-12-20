#!/usr/bin/env tsx
/**
 * Multi-source intelligence — rebuild ontology from maps + seed snapshots,
 * then print ranked decisions for SEO/AEO action.
 *
 * Seeds (optional, latest):
 *   seo-snapshots, reddit-snapshots, competitor-content-snapshots,
 *   ads-intel-snapshots, social-snapshots, keyword-intel-snapshots
 *
 * Usage:
 *   npm run intelligence
 *   npm run intelligence -- --top 15
 *   npm run intelligence -- --type snippet-gap
 *
 * Synthesis only — does not pull GSC/GA4 or paid APIs. To refresh seeds first,
 * use `npm run intel:free` / `intel:search` / `intel:market` / `intel:full` (see suites.ts).
 */

import chalk from 'chalk';
import { parseArgs } from 'node:util';
import { buildIntelligence, type OpportunityType } from '../../ontology/index.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';
import { loadLearnings, loadLedger } from '../../decisions/ledger/store.mjs';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    top: { type: 'string', default: '15' },
    type: { type: 'string' },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const topN = parseInt(String(args.top ?? '15'), 10);
const typeFilter = args.type as OpportunityType | undefined;

async function main() {
  console.log(chalk.bold(`\n=== Intelligence Ontology — ${siteId} ===\n`));

  // The ledger (Postgres) decides what is already tracked, waiting on a result or not to repeat.
  const [{ actions }, learned] = await Promise.all([loadLedger(siteId), loadLearnings(siteId)]);
  const { report, derivedDir } = buildIntelligence({ siteId, ledger: { actions, learned } });

  console.log(chalk.cyan('Seeds loaded'));
  if (report.seedsLoaded.length === 0) {
    console.log(chalk.yellow('  (none: run health / reddit / competitor-content / ads-intel / social first)'));
  } else {
    for (const s of report.seedsLoaded) console.log(chalk.dim(`  · ${s}`));
  }

  console.log(chalk.cyan('\nGraph'));
  console.log(
    chalk.dim(
      `  ${report.graphStats.objects} objects · ${report.graphStats.links} links · window ${report.windowId ?? 'n/a'}`,
    ),
  );
  const types = Object.entries(report.graphStats.byType)
    .sort((a, b) => b[1] - a[1])
    .map(([t, n]) => `${t}:${n}`)
    .join('  ');
  console.log(chalk.dim(`  ${types}`));

  if (report.invariantErrors.length) {
    console.log(chalk.red('\nInvariant errors'));
    for (const e of report.invariantErrors) console.log(chalk.red(`  ✗ ${e}`));
  }
  if (report.invariantWarnings.length) {
    console.log(chalk.yellow('\nWarnings'));
    for (const w of report.invariantWarnings) console.log(chalk.yellow(`  ! ${w}`));
  }

  let decisions = report.decisions.filter((d) => d.type !== 'thin');
  if (typeFilter) decisions = decisions.filter((d) => d.type === typeFilter);
  decisions = decisions.slice(0, topN);

  console.log(chalk.bold(`\nTop decisions (${decisions.length})\n`));
  if (!decisions.length) {
    console.log(chalk.dim('  No decisions yet. Produce seeds then re-run.\n'));
  }

  for (const [i, d] of decisions.entries()) {
    const typeColor =
      d.type === 'snippet-gap'
        ? chalk.yellow
        : d.type === 'scale'
          ? chalk.green
          : d.type === 'content-gap'
            ? chalk.magenta
            : chalk.cyan;
    console.log(`${chalk.bold(`${i + 1}.`)} ${typeColor(`[${d.type}]`)} ${d.title}`);
    console.log(chalk.dim(`   score ${d.score} · action \`${d.action}\` · ${d.sources.join('+')}`));
    for (const r of d.reasons.slice(0, 3)) {
      console.log(chalk.dim(`   • ${r}`));
    }
    for (const e of d.evidence.slice(0, 3)) {
      console.log(chalk.dim(`   ↳ (${e.source}) ${e.summary}`));
    }
    if (d.themes.length) console.log(chalk.dim(`   themes: ${d.themes.join(', ')}`));
    console.log();
  }

  console.log(chalk.bold('Derived output'));
  console.log(chalk.dim(`  ${derivedDir}/graph.json`));
  console.log(chalk.dim(`  ${derivedDir}/decisions.json`));
  console.log(chalk.dim(`  ${derivedDir}/decisions.md\n`));

  if (report.invariantErrors.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(chalk.red(err.message || err));
  process.exit(1);
});
