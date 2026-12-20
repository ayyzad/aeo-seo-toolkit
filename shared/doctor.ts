#!/usr/bin/env tsx
/**
 * Doctor — validate env / credential connections for blog + intelligence.
 *
 * Usage:
 *   npm run doctor
 *   npm run doctor -- --domain blog
 *   npm run doctor -- --domain intelligence
 */

import chalk from 'chalk';
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { ENV_REQUIREMENTS, optional } from './config.js';
import { isKeyRequired, runProbes } from './doctor-probes.js';

const { values: args } = parseArgs({
  options: {
    domain: { type: 'string' },
  },
  strict: false,
});

const domainFilter = args.domain as string | undefined;

type Status = 'ok' | 'missing' | 'warn' | 'skip';

interface CheckResult {
  key: string;
  domain: string;
  status: Status;
  detail: string;
}

function checkPresent(key: string, isRequired: boolean): CheckResult['status'] {
  const val = optional(key, '');
  if (val) return 'ok';
  return isRequired ? 'missing' : 'skip';
}

async function main() {
  console.log(chalk.bold('\n=== AEO + SEO Toolkit Doctor ===\n'));

  const results: CheckResult[] = [];
  const reqs = domainFilter
    ? ENV_REQUIREMENTS.filter(r => r.domain === domainFilter || r.domain === 'shared')
    : ENV_REQUIREMENTS;

  if (domainFilter && !['blog', 'intelligence', 'shared'].includes(domainFilter)) {
    console.error(chalk.red(`Unknown --domain "${domainFilter}". Use blog | intelligence | shared.`));
    process.exit(1);
  }

  for (const req of reqs) {
    const status = checkPresent(req.key, isKeyRequired(req));
    let detail = req.description;

    if (status === 'ok' && (req.key === 'GSC_CREDENTIALS_PATH' || req.key === 'GA4_CREDENTIALS_PATH')) {
      const path = optional(req.key, '');
      if (path && !existsSync(path)) {
        results.push({
          key: req.key,
          domain: req.domain,
          status: 'warn',
          detail: `Set but file not found: ${path}`,
        });
        continue;
      }
      if (path) detail = `${req.description} (${path})`;
    }

    if (status === 'ok' && req.key === 'SANITY_DATASET') {
      detail = `${req.description} → ${optional('SANITY_DATASET', 'production')}`;
    }

    results.push({
      key: req.key,
      domain: req.domain,
      status,
      detail,
    });
  }

  // Grouped print
  const byDomain = new Map<string, CheckResult[]>();
  for (const r of results) {
    const list = byDomain.get(r.domain) ?? [];
    list.push(r);
    byDomain.set(r.domain, list);
  }

  const icon = (s: Status) => {
    if (s === 'ok') return chalk.green('✓');
    if (s === 'missing') return chalk.red('✗');
    if (s === 'warn') return chalk.yellow('!');
    return chalk.dim('·');
  };

  for (const [domain, checks] of byDomain) {
    console.log(chalk.cyan(`${domain}`));
    for (const c of checks) {
      console.log(`  ${icon(c.status)} ${c.key.padEnd(28)} ${chalk.dim(c.detail)}`);
    }
    console.log();
  }

  // Soft live probes when keys are present (fail open — report only)
  console.log(chalk.cyan('live probes'));
  // Only the keys checked above: `--domain intelligence` must not spend a Serper credit.
  const keys = new Set(results.filter(r => r.status === 'ok').map(r => r.key));
  for (const p of await runProbes({ keys })) {
    const mark = p.status === 'ok' ? chalk.green('✓') : p.status === 'fail' ? chalk.yellow('!') : chalk.dim('·');
    console.log(`  ${mark} ${p.name} ${chalk.dim(p.detail)}`);
    if (p.hint) console.log(chalk.dim(`      ${p.hint}`));
  }
  console.log();

  const missing = results.filter(r => r.status === 'missing');
  const warns = results.filter(r => r.status === 'warn');

  if (missing.length === 0 && warns.length === 0) {
    console.log(chalk.green('All required connections look set.\n'));
    process.exit(0);
  }

  if (missing.length > 0) {
    console.log(chalk.red(`${missing.length} required key(s) missing:`));
    for (const m of missing) console.log(chalk.red(`  - ${m.key}`));
  }
  if (warns.length > 0) {
    console.log(chalk.yellow(`${warns.length} warning(s) — intelligence tools may fail until fixed.`));
  }
  console.log(chalk.dim('\nCopy .env.example → .env (or .env.local) and fill in values.\n'));
  process.exit(missing.length > 0 ? 1 : 0);
}

main().catch(err => {
  console.error(chalk.red(`Fatal: ${err.message}`));
  process.exit(1);
});
