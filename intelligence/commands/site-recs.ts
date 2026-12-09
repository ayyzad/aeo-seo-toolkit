#!/usr/bin/env tsx
/**
 * Marketing-site recs cover sheet.
 *
 * Combines existing local reports (engagement, page-meta, indexation) with a
 * domain-level `npx is-agentic` score. Does not re-run health/engagement
 * (those are long); pass --refresh-agentic to skip a cached is-agentic file.
 *
 * Usage:
 *   npm run site-recs
 *   npm run site-recs -- --skip-agentic
 *   npm run site-recs -- --json
 */

import chalk from 'chalk';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import {
  collectSiteRecArtifacts,
  renderSiteRecsMarkdown,
  summarizeIsAgentic,
  type IsAgenticSummary,
} from '../site-recs-lib.js';
import { DEFAULT_SITE_ID } from '../safe-args.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    'skip-agentic': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || DEFAULT_SITE_ID;
const skipAgentic = Boolean(args['skip-agentic']);
const asJson = Boolean(args.json);

function runIsAgentic(domain: string): IsAgenticSummary {
  const cached = resolve(getSiteDir(siteId), 'research', 'is-agentic.json');
  try {
    const proc = spawnSync('npx', ['-y', 'is-agentic', domain, '--json'], {
      encoding: 'utf-8',
      timeout: 180_000,
      maxBuffer: 2_000_000,
    });
    if (proc.error) {
      return { score: null, failures: [], rawOk: false, error: proc.error.message };
    }
    if (proc.status !== 0) {
      const err = (proc.stderr || proc.stdout || `exit ${proc.status}`).slice(0, 400);
      return { score: null, failures: [], rawOk: false, error: err };
    }
    const parsed = JSON.parse(proc.stdout);
    mkdirSync(resolve(getSiteDir(siteId), 'research'), { recursive: true });
    writeFileSync(cached, JSON.stringify(parsed, null, 2) + '\n');
    return summarizeIsAgentic(parsed);
  } catch (err: any) {
    if (existsSync(cached)) {
      try {
        return {
          ...summarizeIsAgentic(JSON.parse(readFileSync(cached, 'utf-8'))),
          error: `live is-agentic failed (${String(err?.message).slice(0, 80)}); used cached research/is-agentic.json`,
        };
      } catch {
        /* fall through */
      }
    }
    return { score: null, failures: [], rawOk: false, error: String(err?.message ?? err) };
  }
}

async function main() {
  const site = getSite(siteId);
  const siteDir = getSiteDir(siteId);
  console.log(chalk.bold(`\n=== Site recs — ${site.displayName} ===\n`));

  const artifacts = collectSiteRecArtifacts(siteDir);
  for (const a of artifacts) {
    console.log(`  ${a.path ? chalk.green('✓') : chalk.yellow('·')} ${a.label}`);
    if (a.path) console.log(chalk.dim(`      ${a.path}`));
  }

  let agentic: IsAgenticSummary;
  if (skipAgentic) {
    const cached = resolve(siteDir, 'research', 'is-agentic.json');
    agentic = existsSync(cached)
      ? summarizeIsAgentic(JSON.parse(readFileSync(cached, 'utf-8')))
      : { score: null, failures: [], rawOk: false, error: 'skipped (--skip-agentic) and no cache' };
  } else {
    console.log(chalk.dim('\n  Running npx is-agentic (domain score; can take a minute)…'));
    agentic = runIsAgentic(site.domain);
    if (agentic.rawOk) {
      console.log(
        chalk.dim(
          `  is-agentic score ${agentic.score ?? '—'} · ${agentic.failures.length} failure(s)`,
        ),
      );
    } else {
      console.log(chalk.yellow(`  is-agentic: ${agentic.error}`));
    }
  }

  const generatedAt = new Date().toISOString();
  const md = renderSiteRecsMarkdown({
    site: siteId,
    domain: site.domain,
    generatedAt,
    artifacts,
    agentic,
  });
  const out = resolve(siteDir, 'research', `site-recs-${generatedAt.slice(0, 10)}.md`);
  mkdirSync(resolve(siteDir, 'research'), { recursive: true });
  writeFileSync(out, md);

  if (asJson) {
    console.log(JSON.stringify({ artifacts, agentic, out }, null, 2));
  } else {
    console.log(chalk.bold(`\nWrote ${out}\n`));
    console.log(chalk.dim('Missing engagement/page-meta? Run `npm run engagement` and `npm run page-meta`.\n'));
  }
}

main().catch((err) => {
  console.error(chalk.red(err.message || err));
  process.exit(1);
});
