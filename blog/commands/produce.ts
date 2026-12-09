#!/usr/bin/env tsx
/**
 * Produce Workflow -- Content production orchestrator
 *
 * Cluster mode (--cluster <id>):
 *   1. Check that cluster's queue level
 *   2. If queue below threshold: run AEO monitor + hydrator for that cluster
 *   3. Run smart-next --cluster <id> x count
 *
 * Discovery mode (no --cluster):
 *   1. Check all cluster queue levels
 *   2. If any below threshold: run AEO monitor + hydrator (all clusters)
 *   3. Run smart-next --discovery x count
 *
 * Usage:
 *   npm run produce -- --cluster <cluster-id>
 *   npm run produce -- --cluster <id> --count 3
 *   npm run produce -- --count 3           # discovery mode
 *   npm run produce -- --dry-run           # passed through to smart-next
 *   npm run produce -- --count 3 --continue-on-error   # keep going after a failed article
 *
 * --cluster must be a registry cluster (clusters.json) or an existing queue
 * directory; it is validated before anything runs. Sub-commands are spawned
 * with argv arrays — never a shell string — so the value can't be interpreted.
 * The loop stops at the first failed article (an unattended retry of a failing
 * stage re-spends on every attempt) unless --continue-on-error is set.
 */

import chalk from 'chalk';
import { spawnSync } from 'node:child_process';
import { readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { listQueue } from '../../shared/lib/queue.js';
import { loadClusters, pausedReason } from '../../shared/lib/cluster-registry.js';
import { runPipeline } from '../pipeline/runner.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    cluster: { type: 'string' },
    count: { type: 'string', default: '1' },
    'min-queue': { type: 'string', default: '5' },
    hub: { type: 'boolean', default: false },
    'skip-refill': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'continue-on-error': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = (args.site as string) || 'example-site';
const clusterArg = args.cluster as string | undefined;
const count = parseInt(String(args.count ?? '1'), 10);
const minQueue = parseInt(String(args['min-queue'] ?? '5'), 10);
if (!Number.isFinite(count) || count < 1) {
  console.error(chalk.red(`Invalid --count "${args.count}" (expected a positive integer)`));
  process.exit(1);
}
if (!Number.isFinite(minQueue) || minQueue < 0) {
  console.error(chalk.red(`Invalid --min-queue "${args['min-queue']}" (expected a non-negative integer)`));
  process.exit(1);
}
const skipRefill = args['skip-refill'] ?? false;
const dryRun = args['dry-run'] ?? false;
const hub = (args.hub ?? false) as boolean;
const continueOnError = (args['continue-on-error'] ?? false) as boolean;
const force = (args.force ?? false) as boolean;

if (hub && !clusterArg) {
  console.error(chalk.red('--hub requires --cluster <id>'));
  process.exit(1);
}

/**
 * Run one of our own npm scripts with an argv array — no shell, so a value
 * that arrived from the CLI or the studio can't become a command. Throws on a
 * non-zero exit so callers can count failures.
 */
function run(script: string, flags: string[] = []): void {
  const npmArgs = ['run', script, ...(flags.length ? ['--', ...flags] : [])];
  console.log(chalk.dim(`\n$ npm ${npmArgs.join(' ')}\n`));
  const result = spawnSync('npm', npmArgs, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `npm run ${script} exited with ${result.status ?? `signal ${result.signal ?? 'unknown'}`}`,
    );
  }
}

const QUEUE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,80}$/;

/** Registry cluster ids plus every existing queue directory (e.g. _standalone). */
function knownQueueIds(targetSiteId: string): string[] {
  const ids = new Set<string>(loadClusters(targetSiteId).map((c) => c.id));
  for (const dir of listClusterQueueDirs(targetSiteId)) ids.add(dir);
  return [...ids].sort();
}

function isKnownQueueId(targetSiteId: string, id: string): boolean {
  return QUEUE_ID_RE.test(id) && knownQueueIds(targetSiteId).includes(id);
}

/**
 * List all cluster queue directory names for a site.
 */
function listClusterQueueDirs(targetSiteId: string): string[] {
  const queuesDir = resolve(getSiteDir(targetSiteId), 'queues');
  if (!existsSync(queuesDir)) return [];

  return readdirSync(queuesDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name);
}

async function main() {
  const site = getSite(siteId);
  const mode = clusterArg ? 'cluster' : 'discovery';

  console.log(chalk.bold(`\n=== Produce Workflow -- ${site.displayName} ===`));
  console.log(chalk.dim(`  Mode: ${mode}${clusterArg ? `, cluster: ${clusterArg}` : ''}\n`));

  // Validated once, for every mode. Before this only --hub checked the id, and
  // the raw value was interpolated into a shell string.
  if (clusterArg && !isKnownQueueId(siteId, clusterArg)) {
    console.error(chalk.red(`Cluster "${clusterArg}" is not in clusters.json and has no queue directory`));
    console.log(chalk.dim(`Known: ${knownQueueIds(siteId).join(', ')}`));
    process.exit(1);
  }

  if (clusterArg) {
    const paused = pausedReason(clusterArg);
    if (paused && !force) {
      console.error(chalk.red(`Cluster "${clusterArg}" is paused — live SERP is not winnable.`));
      console.error(chalk.dim(`  ${paused}`));
      console.error(chalk.dim('  Next produce: pick a live cluster with --cluster <id>. Override with --force.'));
      process.exit(1);
    }
    if (paused && force) {
      console.log(chalk.yellow(`  --force: producing paused cluster "${clusterArg}"`));
      console.log(chalk.dim(`  ${paused}\n`));
    }
  }

  // --hub mode: skip queue, run hub directly
  if (hub) {
    console.log(chalk.cyan('Hub mode: generating hub article for cluster\n'));

    const clusters = loadClusters(siteId);
    const cluster = clusters.find(c => c.id === clusterArg);
    if (!cluster) {
      console.error(chalk.red(`Cluster "${clusterArg}" not found in clusters.json`));
      process.exit(1);
    }

    if (cluster.hubSlug) {
      console.log(chalk.yellow(`Warning: cluster "${clusterArg}" already has a hub at /blog/${cluster.hubSlug}`));
      console.log(chalk.yellow('Continuing anyway — this will create a new draft.\n'));
    }

    // Step 1: Refill queue so hub has planned spoke awareness
    if (!skipRefill) {
      const queue = listQueue(siteId, clusterArg!);
      if (queue.length < minQueue) {
        if (!site.aeoEnabled) {
          console.log(chalk.yellow('  Queue low — AEO is paused for this site, so refill is skipped.'));
          console.log(chalk.dim('  Add spokes with `queue add`, `braindump`, or `keyword-intel` + `intel-act`.\n'));
        } else {
          console.log(chalk.cyan('Step 1: Refilling queue for spoke awareness\n'));
          run('aeo-monitor', ['--site', siteId, '--cluster', clusterArg!]);
          run('hydrate', ['--site', siteId, '--cluster', clusterArg!]);
        }
      } else {
        console.log(chalk.dim(`  Queue has ${queue.length} items — skipping refill\n`));
      }
    }

    // Step 2: Run pipeline directly with hub parameters
    console.log(chalk.cyan('Step 2: Running hub pipeline\n'));

    const runId = await runPipeline({
      site: siteId,
      type: 'hub-article',
      keywords: cluster.targetKeyword,
      questions: undefined,
      author: site.defaultAuthor || 'Unknown',
      dryRun: dryRun as boolean,
      verbose: false,
      clusterId: clusterArg,
      clusterRole: 'hub',
    });

    console.log(chalk.bold(chalk.green(`\n=== Hub article produced (run #${runId}) ===\n`)));
    return;
  }

  // Step 1: Check queue levels
  console.log(chalk.cyan('Step 1: Checking queue levels\n'));

  let needsRefill = false;

  if (clusterArg) {
    // Cluster mode: check only the target cluster's queue
    const queue = listQueue(siteId, clusterArg);
    const status = queue.length < minQueue ? chalk.red(`${queue.length} (low)`) : chalk.green(String(queue.length));
    console.log(`  ${clusterArg.padEnd(40)} ${status}`);
    needsRefill = queue.length < minQueue;
  } else {
    // Discovery mode: check all cluster queues
    const clusterDirs = listClusterQueueDirs(siteId);
    for (const dir of clusterDirs) {
      const paused = pausedReason(dir);
      if (paused && !force) {
        console.log(`  ${dir.padEnd(40)} ${chalk.dim('paused')}`);
        continue;
      }
      const queue = listQueue(siteId, dir);
      const status = queue.length < minQueue ? chalk.red(`${queue.length} (low)`) : chalk.green(String(queue.length));
      console.log(`  ${dir.padEnd(40)} ${status}`);
      if (queue.length < minQueue) {
        needsRefill = true;
      }
    }
  }

  // Step 2: Refill if needed
  if (needsRefill && skipRefill) {
    console.log(chalk.yellow(`\n  Queue low but --skip-refill set -- skipping AEO monitor + hydrator\n`));
  } else if (needsRefill && !site.aeoEnabled) {
    console.log(chalk.yellow(`\n  Queue low but AEO is paused for ${site.displayName} — skipping aeo-monitor + hydrate`));
    console.log(chalk.dim('  Add items with `queue add`, `braindump`, or `keyword-intel` + `intel-act`.\n'));
  } else if (needsRefill) {
    const refillLabel = clusterArg ? `cluster "${clusterArg}"` : 'one or more clusters';
    console.log(chalk.yellow(`\n  ${refillLabel} below ${minQueue} -- refilling\n`));

    const clusterFlags = clusterArg ? ['--cluster', clusterArg] : [];
    console.log(chalk.cyan('Step 2a: Running AEO Monitor'));
    run('aeo-monitor', ['--site', siteId, ...clusterFlags]);

    console.log(chalk.cyan('\nStep 2b: Running Hydrator'));
    run('hydrate', ['--site', siteId, ...clusterFlags]);
  } else {
    console.log(chalk.green(`\n  All queues >= ${minQueue} -- skipping refill\n`));
  }

  // Step 3: Run smart-next x count
  console.log(chalk.cyan(`Step 3: Producing ${count} article(s)\n`));

  const flags: string[] = [];
  if (dryRun) flags.push('--dry-run');
  if (force) flags.push('--force');
  flags.push('--site', siteId);
  if (clusterArg) {
    flags.push('--cluster', clusterArg);
  } else {
    flags.push('--discovery');
  }

  let succeeded = 0;
  let failed = 0;
  for (let i = 0; i < count; i++) {
    console.log(chalk.bold(`\n--- Article ${i + 1}/${count} ---`));
    try {
      run('smart-next', flags);
      succeeded++;
    } catch (err: any) {
      failed++;
      console.log(chalk.red(`\n  Article ${i + 1} failed: ${err.message}`));
      if (i < count - 1 && continueOnError) {
        console.log(chalk.yellow('  --continue-on-error set — continuing with next article...'));
      } else if (i < count - 1) {
        console.log(chalk.yellow('  Stopping here — the same failure would repeat (and re-spend). Re-run once fixed, or pass --continue-on-error.'));
        break;
      }
    }
  }

  if (failed > 0) {
    console.log(chalk.red(`\n=== Produce finished: ${succeeded} succeeded, ${failed} failed ===\n`));
    process.exitCode = 1;
  } else {
    console.log(chalk.bold(chalk.green(`\n=== Produce complete (${succeeded} article(s)) ===\n`)));
  }
}

main().catch((err) => {
  console.error(chalk.red(err.message));
  process.exit(1);
});
