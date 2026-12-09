import ora from 'ora';
import chalk from 'chalk';
import { readFileSync, renameSync, mkdirSync, readdirSync, existsSync, statSync } from 'node:fs';
import { resolve, basename } from 'node:path';
import {
  createRun,
  getRun,
  getArticle,
  updateArticle,
  updateRunStage,
  updateRunStatus,
} from '../../shared/db.js';
import { getSite, getSiteDir, loadSiteBrandKit, loadSiteKnowledgeBase, getContentTypeConfig } from '../../shared/sites/registry.js';
import type { GenerateOptions, BraindumpOptions, StageName, StageContext } from '../../shared/pipeline/types.js';
import { STAGE_ORDER } from '../../shared/pipeline/types.js';
import { runResearch } from '../stages/01-research.js';
import { runBrief } from '../stages/02-brief.js';
import { runArticle } from '../stages/03-article.js';
import { runBrandInsert } from '../stages/04-brand-insert.js';
import { runHandoff } from '../stages/handoff.js';
import { RewritePending, runRewrite } from '../stages/rewrite.js';
import { runLinks } from '../stages/links.js';
import { runVerify } from '../stages/05-verify.js';
import { runFaq } from '../stages/06-faq.js';
import { classifyBraindump } from '../stages/classify.js';
import { extractFromBraindump } from '../stages/extract.js';
import { exportRun } from '../../shared/lib/export.js';
import { setUsageContext } from '../../shared/lib/anthropic.js';
import { getRunUsage } from '../../shared/db.js';
import { recordPublishedDoc } from '../../shared/lib/queue.js';
import { publishArticle } from '../../shared/content/publish.js';

type StageFunction = (ctx: StageContext) => Promise<void>;

const SHARED_STAGES: Record<Exclude<StageName, 'publish'>, StageFunction> = {
  'research': runResearch,
  'brief': runBrief,
  'article': runArticle,
  'brand-insert': runBrandInsert,
  'handoff': runHandoff,
  'rewrite': runRewrite,
  'links': runLinks,
  'verify': runVerify,
  'faq': runFaq,
};

const STAGE_LABELS: Record<StageName, string> = {
  'research': 'Researching competitors',
  'brief': 'Generating content brief',
  'article': 'Writing article',
  'brand-insert': 'Inserting brand mention',
  'handoff': 'Writing the draft for review',
  'rewrite': 'Reading your rewrite',
  'links': 'Adding links to your rewrite',
  'verify': 'Verifying sources',
  'faq': 'Generating FAQ',
  'publish': 'Publishing',
};

export async function runPipeline(options: GenerateOptions): Promise<number> {
  const siteId = options.site;
  const site = getSite(siteId);

  // Validate content type
  getContentTypeConfig(site, options.type);

  const run = createRun(siteId, {
    type: options.type,
    keywords: options.keywords,
    questions: options.questions,
    products: options.products,
    brands: options.brands,
    topics: options.topics,
    author: options.author || site.defaultAuthor || 'Unknown',
    clusterId: options.clusterId,
    clusterRole: options.clusterRole,
    aeoIntel: options.aeoIntel,
  });

  console.log(chalk.bold(`\nPipeline run #${run.id} started`));
  console.log(chalk.dim(`Site: ${site.displayName} | Type: ${run.type} | Keywords: ${run.keywords || 'N/A'}\n`));

  await executePipeline(siteId, run.id, options);
  return run.id;
}

export async function retryPipeline(siteId: string, runId: number, options?: Partial<GenerateOptions>): Promise<void> {
  const run = getRun(siteId, runId);
  if (!run) {
    console.error(chalk.red(`Run #${runId} not found`));
    process.exit(1);
  }

  console.log(chalk.bold(`\nResuming pipeline run #${run.id}`));
  console.log(chalk.dim(`Last completed stage: ${run.lastCompletedStage || 'none'}\n`));

  const site = getSite(siteId);

  const mergedOptions: GenerateOptions = {
    site: siteId,
    type: run.type,
    keywords: run.keywords || undefined,
    questions: run.questions || undefined,
    products: run.products?.split(',') || undefined,
    brands: run.brands?.split(',') || undefined,
    topics: run.topics || undefined,
    author: run.author || site.defaultAuthor || 'Unknown',
    clusterId: run.clusterId ?? undefined,
    clusterRole: run.clusterRole ?? undefined,
    aeoIntel: run.aeoIntel ?? undefined,
    dryRun: options?.dryRun ?? false,
    verbose: options?.verbose ?? false,
    acceptRetained: options?.acceptRetained ?? false,
  };

  await executePipeline(siteId, runId, mergedOptions);
}

export async function runBraindumpPipeline(options: BraindumpOptions): Promise<number> {
  const siteId = options.site;
  const site = getSite(siteId);

  // Resolve brain dump file
  const braindumpsDir = resolve(getSiteDir(siteId), 'braindumps');
  let filePath: string;

  if (options.file) {
    filePath = resolve(options.file);
  } else {
    // Pick the oldest unprocessed .md file
    if (!existsSync(braindumpsDir)) {
      console.error(chalk.red(`No braindumps directory found at ${braindumpsDir}`));
      process.exit(1);
    }
    const files = readdirSync(braindumpsDir)
      .filter((f) => f.endsWith('.md'))
      .sort((a, b) => {
        const aTime = statSync(resolve(braindumpsDir, a)).mtimeMs;
        const bTime = statSync(resolve(braindumpsDir, b)).mtimeMs;
        return aTime - bTime; // oldest first, as documented
      });
    if (files.length === 0) {
      console.log(chalk.yellow('No brain dump files found.'));
      process.exit(0);
    }
    filePath = resolve(braindumpsDir, files[0]);
  }

  const braindumpText = readFileSync(filePath, 'utf-8').trim();
  if (!braindumpText) {
    console.error(chalk.red(`Brain dump file is empty: ${filePath}`));
    process.exit(1);
  }

  console.log(chalk.bold(`\nBrain dump: ${basename(filePath)}`));
  console.log(chalk.dim(`${braindumpText.slice(0, 120)}...\n`));

  // Step 1: Classify content type
  let contentType: string;
  if (options.type) {
    contentType = options.type;
    getContentTypeConfig(site, contentType); // validate
    console.log(chalk.dim(`Content type: ${contentType} (manual override)\n`));
  } else {
    const spinner = ora('Classifying brain dump').start();
    const classification = await classifyBraindump(braindumpText, site);
    contentType = classification.type;
    spinner.succeed(`Classified as: ${contentType} — ${classification.reasoning}`);
  }

  // Step 2: Extract structured inputs
  const extractSpinner = ora('Extracting keywords, questions, and claims').start();
  const extraction = await extractFromBraindump(braindumpText, contentType);
  extractSpinner.succeed(
    `Extracted: "${extraction.keywords}" + ${extraction.questions.length} questions + ${extraction.claimsToVerify.length} claims`,
  );

  // Step 3: Create pipeline run with extracted data
  const author = options.author || site.defaultAuthor || 'Unknown';
  const run = createRun(siteId, {
    type: contentType,
    keywords: extraction.keywords,
    questions: extraction.questions.join(' | '),
    topics: extraction.topics,
    author,
    clusterId: options.clusterId,
    clusterRole: options.clusterRole,
  });

  // Step 4: Store braindump context on the article record
  updateArticle(siteId, run.id, {
    braindump: braindumpText,
    braindumpAngle: extraction.uniqueValue
      ? `${extraction.angle}\nUnique data/POV to lead with (not found elsewhere online): ${extraction.uniqueValue}`
      : extraction.angle,
    claimsToVerify: extraction.claimsToVerify,
  });

  console.log(chalk.bold(`\nPipeline run #${run.id} started`));
  console.log(chalk.dim(`Site: ${site.displayName} | Type: ${contentType} | Keywords: ${extraction.keywords}\n`));

  // Step 5: Execute the standard pipeline (research → publish)
  await executePipeline(siteId, run.id, {
    site: siteId,
    type: contentType,
    keywords: extraction.keywords,
    questions: extraction.questions.join(' | '),
    topics: extraction.topics,
    author,
    clusterId: options.clusterId,
    clusterRole: options.clusterRole,
    dryRun: options.dryRun,
    verbose: options.verbose,
  });

  // Step 6: Move file to done/
  const doneDir = resolve(braindumpsDir, 'done');
  mkdirSync(doneDir, { recursive: true });
  const destPath = resolve(doneDir, basename(filePath));
  renameSync(filePath, destPath);
  console.log(chalk.dim(`Moved brain dump to: ${destPath}\n`));

  return run.id;
}

async function executePipeline(siteId: string, runId: number, options: GenerateOptions) {
  const site = getSite(siteId);
  const brandKit = loadSiteBrandKit(siteId);
  const knowledgeBase = loadSiteKnowledgeBase(siteId);

  const run = getRun(siteId, runId)!;

  // Determine which stages to skip
  const lastCompleted = run.lastCompletedStage;
  const startIdx = lastCompleted ? STAGE_ORDER.indexOf(lastCompleted) + 1 : 0;
  const stagesToRun = STAGE_ORDER.slice(startIdx);

  const filteredStages = stagesToRun;

  updateRunStatus(siteId, runId, 'running');

  for (const stage of filteredStages) {
    // Skip publish in dry-run mode
    if (options.dryRun && stage === 'publish') {
      console.log(chalk.yellow('  Skipping publish (--dry-run)'));
      continue;
    }

    const spinner = ora({
      text: STAGE_LABELS[stage],
      prefixText: chalk.dim(`  [${STAGE_ORDER.indexOf(stage) + 1}/${STAGE_ORDER.length}]`),
    }).start();

    setUsageContext({ siteId, runId, stage });
    try {
      const ctx: StageContext = {
        run: getRun(siteId, runId)!,
        article: getArticle(siteId, runId),
        options,
        site,
        brandKit,
        knowledgeBase,
      };

      if (stage === 'publish') {
        await (site.publish ? site.publish(ctx) : publishArticle(ctx));
      } else {
        await SHARED_STAGES[stage](ctx);
      }

      updateRunStage(siteId, runId, stage);
      spinner.succeed(STAGE_LABELS[stage]);
      if (stage === 'publish') {
        const docId = getArticle(siteId, runId).sanityDocId;
        if (docId) recordPublishedDoc(siteId, runId, docId);
      }
    } catch (err: any) {
      setUsageContext(null);
      if (err instanceof RewritePending) {
        // Not a failure: the run waits in the drafts folder until a person marks it ready.
        spinner.info('Waiting for the rewrite');
        updateRunStatus(siteId, runId, 'awaiting-rewrite');
        const draft = getArticle(siteId, runId).draftPath;
        console.log(chalk.cyan(`\nDraft for run #${runId} is in the drafts folder:`));
        console.log(`  ${draft}`);
        console.log(chalk.dim('Rewrite the body in your own words, set `status: ready` in its frontmatter, then run:'));
        console.log(chalk.dim(`  npm run finish -- --site ${siteId}\n`));
        exportRun(siteId, runId);
        return;
      }
      spinner.fail(`${STAGE_LABELS[stage]} — ${err.message}`);
      updateRunStatus(siteId, runId, 'failed', err.message);

      if (options.verbose) {
        console.error(chalk.red(err.stack));
      }

      console.log(chalk.yellow(`\nRetry with: npm run retry -- --site ${siteId} --id ${runId}\n`));
      process.exit(1);
    }
  }

  setUsageContext(null);
  updateRunStatus(siteId, runId, 'completed');
  const finalArticle = getArticle(siteId, runId);

  console.log(chalk.green('\nPipeline completed successfully!'));
  const usage = getRunUsage(siteId, runId);
  if (usage.calls > 0) {
    const stages = Object.entries(usage.byStage).map(([st, c]) => `${st} $${c.toFixed(3)}`).join(' · ');
    console.log(chalk.dim(`Claude usage: ${usage.calls} calls · ${usage.inputTokens.toLocaleString()} in / ${usage.outputTokens.toLocaleString()} out · cache reads ${usage.cacheReadTokens.toLocaleString()} · ≈$${usage.costUsd.toFixed(3)} (${stages})`));
  }
  const vr = finalArticle.verifyReport;
  if (vr?.factCheckError) {
    console.log(chalk.red(`Needs review: fact-check failed (${vr.factCheckError}); ${vr.uncited.length} uncited claim(s) unreviewed.`));
  } else if (vr?.suspect?.length) {
    console.log(chalk.yellow(`Needs review: ${vr.suspect.length} suspect claim(s) — see 05-verify.md in the export.`));
  }
  if (finalArticle.sanityDocId) {
    console.log(chalk.dim(`Draft ID: ${finalArticle.sanityDocId}`));
  }
  if (options.dryRun) {
    console.log(chalk.yellow('Dry run — no document pushed to Sanity'));
  }

  // Auto-export stage outputs to markdown
  const outDir = exportRun(siteId, runId);
  console.log(chalk.dim(`Output exported to: ${outDir}`));
  console.log('');
}
