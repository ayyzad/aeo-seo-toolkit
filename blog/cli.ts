#!/usr/bin/env node
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import chalk from 'chalk';
import { runPipeline, retryPipeline, runBraindumpPipeline } from './pipeline/runner.js';
import { readFileSync } from 'node:fs';
import { listRuns, getArticle, listRunsAwaitingRewrite } from '../shared/db.js';
import { findDraftFile } from './stages/rewrite.js';
import { parseDraft, READY_STATUS } from './lib/draft-file.js';
import { exportRun } from '../shared/lib/export.js';
import { peekNext, completeNext, listQueue, addToQueue, completeEntry, listQueueIds } from '../shared/lib/queue.js';
import { listSites, getSite, getContentTypeConfig } from '../shared/sites/registry.js';
import type { AeoIntel } from '../shared/pipeline/types.js';

yargs(hideBin(process.argv))
  .scriptName('content-pipeline')
  .option('site', {
    alias: 's',
    type: 'string',
    choices: listSites(),
    default: 'example-site',
    describe: 'Site to operate on',
  })
  .command(
    'generate',
    'Generate a new article',
    (yargs) =>
      yargs
        .option('type', {
          alias: 't',
          type: 'string',
          demandOption: true,
          describe: 'Content type (depends on site)',
        })
        .option('keywords', {
          alias: 'k',
          type: 'string',
          describe: 'Target keywords',
        })
        .option('questions', {
          alias: 'q',
          type: 'string',
          describe: 'Questions to answer',
        })
        .option('products', {
          type: 'string',
          describe: 'Comma-separated product names to cover',
        })
        .option('brands', {
          type: 'string',
          describe: 'Comma-separated brand names',
        })
        .option('topics', {
          type: 'string',
          describe: 'Topic focus',
        })
        .option('author', {
          alias: 'a',
          type: 'string',
          describe: 'Author name (defaults to site config)',
        })
        .option('dry-run', {
          type: 'boolean',
          default: false,
          describe: 'Run pipeline without pushing to Sanity',
        })
        .option('verbose', {
          alias: 'v',
          type: 'boolean',
          default: false,
          describe: 'Verbose error output',
        }),
    async (argv) => {
      const siteId = argv.site as string;
      const site = getSite(siteId);

      // Validate type against site's content types
      const validTypes = site.contentTypes.map((c) => c.name);
      if (!validTypes.includes(argv.type)) {
        console.error(chalk.red(`Invalid type "${argv.type}" for site "${siteId}". Valid types: ${validTypes.join(', ')}`));
        process.exit(1);
      }

      await runPipeline({
        site: siteId,
        type: argv.type,
        keywords: argv.keywords,
        questions: argv.questions,
        products: argv.products?.split(',').map((s) => s.trim()),
        brands: argv.brands?.split(',').map((s) => s.trim()),
        topics: argv.topics,
        author: argv.author || site.defaultAuthor || 'Unknown',
        dryRun: argv['dry-run'],
        verbose: argv.verbose,
      });
    },
  )
  .command(
    'braindump',
    'Process a brain dump through the full pipeline',
    (yargs) =>
      yargs
        .option('file', {
          alias: 'f',
          type: 'string',
          describe: 'Path to a specific .md brain dump file',
        })
        .option('type', {
          alias: 't',
          type: 'string',
          describe: 'Force a content type (skips auto-classification)',
        })
        .option('author', {
          alias: 'a',
          type: 'string',
          describe: 'Author name (defaults to site config)',
        })
        .option('cluster', {
          type: 'string',
          describe: 'Assign the article to a topic cluster (cluster ID)',
        })
        .option('cluster-role', {
          type: 'string',
          choices: ['hub', 'spoke', 'standalone'],
          default: 'spoke',
          describe: 'Role within the cluster (only used with --cluster)',
        })
        .option('dry-run', {
          type: 'boolean',
          default: false,
          describe: 'Run pipeline without pushing to Sanity',
        })
        .option('verbose', {
          alias: 'v',
          type: 'boolean',
          default: false,
          describe: 'Verbose error output',
        }),
    async (argv) => {
      const siteId = argv.site as string;
      const site = getSite(siteId);

      // Validate type if provided
      if (argv.type) {
        const validTypes = site.contentTypes.map((c) => c.name);
        if (!validTypes.includes(argv.type)) {
          console.error(chalk.red(`Invalid type "${argv.type}" for site "${siteId}". Valid types: ${validTypes.join(', ')}`));
          process.exit(1);
        }
      }

      await runBraindumpPipeline({
        site: siteId,
        file: argv.file,
        type: argv.type,
        author: argv.author,
        clusterId: argv.cluster as string | undefined,
        clusterRole: argv.cluster ? (argv['cluster-role'] as string) : undefined,
        dryRun: argv['dry-run'],
        verbose: argv.verbose,
      });
    },
  )
  .command(
    'list',
    'Show tracked pipeline runs',
    () => {},
    (argv) => {
      const siteId = argv.site as string;
      const runs = listRuns(siteId);
      if (runs.length === 0) {
        console.log(chalk.dim('No pipeline runs yet.'));
        return;
      }
      console.log(chalk.bold(`\nPipeline Runs (${siteId}):\n`));
      for (const run of runs) {
        const statusColor =
          run.status === 'completed'
            ? chalk.green
            : run.status === 'failed'
              ? chalk.red
              : run.status === 'awaiting-rewrite'
                ? chalk.cyan
                : chalk.yellow;
        console.log(
          `  #${run.id}  ${statusColor(run.status.padEnd(16))} ${run.type.padEnd(16)} ${(run.keywords || run.brands || '').padEnd(30)} ${chalk.dim(run.createdAt)}`,
        );
        if (run.errorMessage) {
          console.log(chalk.red(`        Error: ${run.errorMessage}`));
        }
      }
      console.log('');
    },
  )
  .command(
    'retry',
    'Resume a failed pipeline run',
    (yargs) =>
      yargs
        .option('id', {
          type: 'number',
          demandOption: true,
          describe: 'Run ID to retry',
        })
        .option('dry-run', {
          type: 'boolean',
          default: false,
        })
        .option('verbose', {
          alias: 'v',
          type: 'boolean',
          default: false,
        })
        .option('accept-retained', {
          type: 'boolean',
          default: false,
          describe: 'Accept a rewrite that keeps more of the LLM draft verbatim than the limit',
        }),
    async (argv) => {
      const siteId = argv.site as string;
      await retryPipeline(siteId, argv.id, {
        dryRun: argv['dry-run'],
        verbose: argv.verbose,
        acceptRetained: argv['accept-retained'],
      });
    },
  )
  .command(
    'finish',
    'Publish every draft in the drafts folder that has been rewritten and marked `status: ready`',
    (yargs) =>
      yargs
        .option('id', {
          type: 'number',
          describe: 'Finish only this run',
        })
        .option('dry-run', {
          type: 'boolean',
          default: false,
          describe: 'Run every stage but do not push to Sanity',
        })
        .option('accept-retained', {
          type: 'boolean',
          default: false,
          describe: 'Accept a rewrite that keeps more of the LLM draft verbatim than the limit',
        })
        .option('verbose', {
          alias: 'v',
          type: 'boolean',
          default: false,
        }),
    async (argv) => {
      const siteId = argv.site as string;
      const site = getSite(siteId);
      const waiting = listRunsAwaitingRewrite(siteId).filter((r) => argv.id === undefined || r.id === argv.id);
      if (waiting.length === 0) {
        console.log(chalk.dim(argv.id === undefined ? 'No drafts are waiting for a rewrite.' : `Run #${argv.id} is not waiting for a rewrite.`));
        return;
      }

      const ready: number[] = [];
      for (const run of waiting) {
        const path = findDraftFile(site, run.id, getArticle(siteId, run.id).draftPath);
        let status = 'missing';
        if (path) {
          try {
            status = parseDraft(readFileSync(path, 'utf-8')).props.status ?? 'draft';
          } catch (err: any) {
            status = `unreadable: ${err.message.split('\n')[0]}`;
          }
        }
        const label = status === READY_STATUS ? chalk.green('ready') : chalk.dim(status);
        console.log(`  #${run.id}  ${label.padEnd(18)} ${path ?? '(draft file not found)'}`);
        if (status === READY_STATUS) ready.push(run.id);
      }
      if (ready.length === 0) {
        console.log(chalk.dim('\nNothing marked ready. Set `status: ready` in a draft once its body is rewritten.\n'));
        return;
      }

      for (const id of ready) {
        await retryPipeline(siteId, id, {
          dryRun: argv['dry-run'],
          verbose: argv.verbose,
          acceptRetained: argv['accept-retained'],
        });
      }
    },
  )
  .command(
    'export',
    'Export a run\'s outputs to markdown files',
    (yargs) =>
      yargs.option('id', {
        type: 'number',
        demandOption: true,
        describe: 'Run ID to export',
      }),
    (argv) => {
      const siteId = argv.site as string;
      const outDir = exportRun(siteId, argv.id);
      console.log(chalk.green(`Exported to: ${outDir}`));
    },
  )
  .command(
    'next',
    'Run the next queued item',
    (yargs) =>
      yargs
        .option('type', {
          alias: 't',
          type: 'string',
          demandOption: true,
          describe: 'Queue type to pull from',
        })
        .option('dry-run', {
          type: 'boolean',
          default: false,
          describe: 'Run pipeline without pushing to Sanity',
        })
        .option('verbose', {
          alias: 'v',
          type: 'boolean',
          default: false,
          describe: 'Verbose error output',
        }),
    async (argv) => {
      const siteId = argv.site as string;
      const site = getSite(siteId);
      const type = argv.type as string;

      // Validate type
      const validTypes = site.contentTypes.map((c) => c.name);
      if (!validTypes.includes(type)) {
        console.error(chalk.red(`Invalid type "${type}" for site "${siteId}". Valid types: ${validTypes.join(', ')}`));
        process.exit(1);
      }

      // Queues are keyed by cluster (or _standalone) since the migration; a
      // content-type queue dir is legacy. Fall back to _standalone filtered by type.
      const queueId = listQueueIds(siteId).includes(type) ? type : '_standalone';
      const entry = listQueue(siteId, queueId).find((e) => e.contentType === type) ?? null;
      if (!entry) {
        console.log(chalk.yellow(`No ${type} items in the ${queueId} queue.`));
        process.exit(0);
      }

      console.log(chalk.bold(`\nRunning next ${type} from queue:`));
      console.log(chalk.dim(JSON.stringify(entry, null, 2) + '\n'));

      const runId = await runPipeline({
        site: siteId,
        type,
        keywords: entry.keywords as string | undefined,
        questions: entry.questions as string | undefined,
        brands: (entry.brands as string[] | undefined)?.map((s) => s.trim()),
        topics: entry.topics as string | undefined,
        author: site.defaultAuthor || 'Unknown',
        dryRun: argv['dry-run'],
        verbose: argv.verbose,
        aeoIntel: entry.aeoIntel as AeoIntel | undefined,
      });

      const article = getArticle(siteId, runId);
      if (argv['dry-run']) {
        console.log(chalk.yellow('Dry run — entry left in the queue.\n'));
        return;
      }
      completeEntry(siteId, queueId, entry, runId, article.sanityDocId);
      console.log(chalk.green(`Moved to done. ${listQueue(siteId, queueId).length} item(s) remaining.\n`));
    },
  )
  .command(
    'queue',
    'List or add queue entries',
    (yargs) =>
      yargs
        .command(
          'add',
          'Add an entry to the queue',
          (yargs) =>
            yargs
              .option('type', {
                alias: 't',
                type: 'string',
                demandOption: true,
                describe: 'Queue type',
              })
              .option('keywords', {
                alias: 'k',
                type: 'string',
                describe: 'Target keywords',
              })
              .option('questions', {
                alias: 'q',
                type: 'string',
                describe: 'Questions to answer',
              })
              .option('topics', {
                type: 'string',
                describe: 'Topic focus',
              })
              .option('brands', {
                type: 'string',
                describe: 'Comma-separated brand names',
              })
              .option('cluster', {
                type: 'string',
                describe: 'Cluster id to queue into (default: _standalone)',
              }),
          (argv) => {
            const siteId = argv.site as string;
            const type = argv.type as string;
            // Queue dirs are cluster ids (or _standalone); a content-type dir
            // would be picked up by discovery as a phantom cluster.
            const clusterId = (argv.cluster as string | undefined) || '_standalone';
            const entry: Record<string, unknown> = {
              contentType: type,
              clusterRole: clusterId === '_standalone' ? 'standalone' : 'spoke',
              ...(clusterId !== '_standalone' ? { clusterId } : {}),
            };
            if (argv.keywords) entry.keywords = argv.keywords;
            if (argv.questions) entry.questions = argv.questions;
            if (argv.topics) entry.topics = argv.topics;
            if (argv.brands) entry.brands = argv.brands.split(',').map((s: string) => s.trim());

            addToQueue(siteId, clusterId, entry as import('../shared/lib/queue.js').QueueEntry);
            console.log(chalk.green(`Added to ${clusterId} queue (${type}). ${listQueue(siteId, clusterId).length} item(s) total.`));
          },
        )
        .option('type', {
          alias: 't',
          type: 'string',
          demandOption: true,
          describe: 'Queue type',
        }),
    (argv) => {
      // Default action: list queue
      if (argv._.length === 1) {
        const siteId = argv.site as string;
        const type = argv.type as string;
        const entries = listQueue(siteId, type);
        if (entries.length === 0) {
          console.log(chalk.dim(`No items in the ${type} queue.`));
          return;
        }
        console.log(chalk.bold(`\n${type} queue (${entries.length} item(s)):\n`));
        entries.forEach((entry, i) => {
          console.log(chalk.cyan(`  ${i + 1}.`), JSON.stringify(entry));
        });
        console.log('');
      }
    },
  )
  .demandCommand(1, 'Please specify a command')
  .strict()
  .help()
  .parse();
