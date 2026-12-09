#!/usr/bin/env tsx
/**
 * Close the intelligence → action loop.
 *
 * Reads ontology/derived/decisions.json (+ open experiments) and prints
 * concrete npm commands. Default is dry-run (plan only). Never publishes.
 *
 * Usage:
 *   npm run intel-act
 *   npm run intel-act -- --top 10
 *   npm run intel-act -- --type optimize-meta
 *   npm run intel-act -- --execute-meta   # run optimize-meta drafts for meta actions (no live)
 */

import chalk from 'chalk';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { daysSince, fmtDate } from '../dates.js';
import { assertSafeId, DEFAULT_SITE_ID, isSafeId } from '../safe-args.js';
import type { Decision } from '../../ontology/types.js';

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    top: { type: 'string', default: '15' },
    type: { type: 'string' },
    'execute-meta': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
  },
  strict: false,
});

const siteId = assertSafeId((args.site as string) || DEFAULT_SITE_ID, 'site id');
const topN = parseInt(String(args.top ?? '15'), 10);
const typeFilter = args.type as string | undefined;
const executeMeta = Boolean(args['execute-meta']);
const force = Boolean(args.force);

interface ExperimentsFile {
  experiments: Array<{
    id: string;
    kind: string;
    status: string;
    slug?: string;
    publishedAt?: string;
    nextCheckBy?: string;
    checkCommand?: string;
    checkAfterDays?: number[];
  }>;
}

function loadDecisions(): Decision[] {
  const p = join('sites', siteId, 'ontology', 'derived', 'decisions.json');
  if (!existsSync(p)) {
    console.error(chalk.red(`No decisions at ${p}. Run: npm run intelligence`));
    process.exit(1);
  }
  const raw = JSON.parse(readFileSync(p, 'utf-8'));
  return (raw.decisions || []) as Decision[];
}

function loadExperiments(): ExperimentsFile['experiments'] {
  const p = join('sites', siteId, 'experiments.json');
  if (!existsSync(p)) return [];
  try {
    return (JSON.parse(readFileSync(p, 'utf-8')) as ExperimentsFile).experiments || [];
  } catch {
    return [];
  }
}

function pageSlugFromSubject(subjectId: string): string | null {
  // page:<site-id>:my-slug
  const m = subjectId.match(/^page:[^:]+:(.+)$/);
  return m ? m[1] : null;
}

/**
 * Theme code → cluster id. Optional per-site file `sites/<site>/ontology/maps/theme-clusters.json`
 * (`{ "pricing": "buying-guides", ... }`); without it no cluster is suggested and the plan
 * falls back to the cluster-less command.
 */
function loadThemeClusters(): Record<string, string> {
  const p = join('sites', siteId, 'ontology', 'maps', 'theme-clusters.json');
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, 'utf-8')) as Record<string, string>;
  } catch {
    return {};
  }
}

function clusterFromTheme(themes: string[]): string | null {
  const map = loadThemeClusters();
  for (const t of themes) {
    const id = map[t];
    if (id && isSafeId(id)) return id;
  }
  return null;
}

/** Only blog articles can be meta/content-optimized; series and site pages need their own handling. */
function isArticleSlug(slug: string): boolean {
  return isSafeId(slug) && !slug.startsWith('series');
}

export interface ActPlanItem {
  decisionId: string;
  type: string;
  score: number;
  title: string;
  action: string;
  commands: string[];
  notes: string[];
}

export function planFromDecision(d: Decision): ActPlanItem {
  const slug = pageSlugFromSubject(d.subjectId);
  const commands: string[] = [];
  const notes: string[] = [];

  const act = d.action || '';

  if (act.includes('optimize-meta') || d.type === 'snippet-gap' || d.type === 'ctr-waste') {
    if (slug && !isArticleSlug(slug)) {
      notes.push(`/blog/${slug} is a series or site page — optimize-meta only handles articles; edit its title/description in the site's own code`);
    } else if (slug) {
      commands.push(`npm run optimize-meta -- --slug ${slug}`);
      notes.push('Default writes a draft for review before anything goes live; use --dry-run to preview');
      notes.push('After publish: npm run optimize-meta -- --mark-published --slug ' + slug);
      notes.push('Later: npm run check-meta -- --slug ' + slug);
    } else {
      notes.push('No page slug on subject — map manually');
    }
  } else if (act.includes('optimize-content') || d.type === 'content-gap') {
    if (slug && !isArticleSlug(slug)) {
      notes.push(`/blog/${slug} is not an article — no content optimization`);
    } else if (slug) {
      commands.push(`npm run optimize-content -- --slug ${slug}`);
      notes.push('Creates a draft for body enhancement; never auto-publishes');
    }
  } else if (act.includes('internal-links') || d.type === 'scale') {
    if (slug) {
      commands.push(`# link-audit --site ${siteId}  (find cluster siblings to link toward ${slug})`);
      notes.push('Scale = interlink cluster siblings toward this strong page; promo is manual');
      notes.push(`Strong page: /blog/${slug}`);
    }
  } else if (
    act.includes('produce') ||
    act.includes('hydrate') ||
    d.type === 'white-space-angle' ||
    d.type === 'community-pain' ||
    d.type === 'keyword-gap'
  ) {
    const cluster = clusterFromTheme(d.themes || []);
    if (cluster) {
      commands.push(`npm run hydrate -- --cluster ${cluster} --dry-run`);
      commands.push(`npm run produce -- --cluster ${cluster} --count 1`);
    } else {
      commands.push('npm run hydrate -- --dry-run');
    }
    if (d.type === 'keyword-gap') {
      notes.push('From DataForSEO Labs — weekly keyword-intel seed; hydrate now scores volume/KD before enqueueing');
      if (cluster) commands.push(`npm run ranks -- --cluster ${cluster} --dry-run`);
    }
    notes.push('Content creation — hold if theme needs product/landing schema work (e.g. privacy)');
    notes.push(`Themes: ${(d.themes || []).join(', ') || 'n/a'}`);
  } else if (act === 'cta-placement') {
    // Page or channel whose visits don't reach the conversion event.
    commands.push('npm run engagement -- --days 28');
    notes.push(
      slug
        ? `Check where the call to action sits on ${slug === 'home' ? '/' : `/${slug}`} (engagement's CTA-placement section) and fix it in the site's own code`
        : `Channel lands somewhere that doesn't convert; find its landing pages in the engagement report`,
    );
  } else if (act.startsWith('grow-channel:')) {
    const cls = act.slice('grow-channel:'.length);
    if (cls === 'search') {
      commands.push('npm run keyword-intel -- --dry-run', 'npm run intelligence -- --type keyword-gap');
    } else if (cls === 'ai-assistant') {
      commands.push('npm run prospect -- --dry-run');
      notes.push('Citation targets come from the last full scan — refresh with npm run aeo-monitor (paid: ChatGPT + Gemini calls)');
    } else {
      notes.push('No engine command grows this channel — act on it manually');
    }
    notes.push('Channel converts above the site — spend the next content/outreach effort here');
  } else {
    notes.push(`Unhandled action "${act}" — inspect decision manually`);
  }

  return {
    decisionId: d.id,
    type: d.type,
    score: d.score,
    title: d.title,
    action: d.action,
    commands,
    notes,
  };
}

async function main() {
  console.log(chalk.bold(`\n=== Intel Act — ${siteId} ===\n`));

  // Due experiments
  const experiments = loadExperiments().filter((e) => e.status === 'running' || e.status === 'open');
  if (experiments.length) {
    console.log(chalk.cyan('Open experiments'));
    const today = fmtDate(new Date());
    for (const e of experiments) {
      const due = e.nextCheckBy;
      const overdue = due && due <= today;
      const age = e.publishedAt ? daysSince(e.publishedAt) : null;
      const flag = overdue ? chalk.red(' DUE') : chalk.dim('');
      console.log(
        `  · ${e.id} [${e.kind}] status=${e.status}` +
          (age != null ? ` · ${age}d since publish` : '') +
          (due ? ` · nextCheckBy ${due}` : '') +
          flag,
      );
      if (e.checkCommand) console.log(chalk.dim(`    ${e.checkCommand}`));
    }
    console.log();
  } else {
    console.log(chalk.dim('No running experiments in sites/' + siteId + '/experiments.json\n'));
  }

  let decisions = loadDecisions().filter((d) => d.type !== 'thin');
  if (typeFilter) {
    decisions = decisions.filter(
      (d) => d.type === typeFilter || d.action.includes(typeFilter),
    );
  }
  decisions = decisions.sort((a, b) => b.score - a.score).slice(0, topN);

  const plans = decisions.map(planFromDecision);

  console.log(chalk.cyan(`Plan (top ${plans.length}) — dry-run commands, no publish\n`));

  const metaSlugs: string[] = [];

  for (const [i, p] of plans.entries()) {
    console.log(`${chalk.bold(`${i + 1}.`)} [${p.type}] ${p.title}`);
    console.log(chalk.dim(`   score ${p.score} · action \`${p.action}\``));
    for (const n of p.notes) console.log(chalk.dim(`   • ${n}`));
    for (const c of p.commands) console.log(chalk.green(`   $ ${c}`));
    console.log();

    for (const c of p.commands) {
      const m = c.match(/optimize-meta -- --slug (\S+)/);
      if (m && isSafeId(m[1])) metaSlugs.push(m[1]);
    }
  }

  if (executeMeta && metaSlugs.length) {
    const unique = [...new Set(metaSlugs)];
    console.log(chalk.bold(`\nExecuting meta drafts for ${unique.length} slug(s)…\n`));
    for (const slug of unique) {
      const cmd = [
        'tsx',
        'intelligence/commands/optimize-meta.ts',
        '--site',
        siteId,
        '--slug',
        slug,
        ...(force ? ['--force'] : []),
      ];
      console.log(chalk.cyan(`\n→ ${slug}`));
      const r = spawnSync('npx', cmd, { stdio: 'inherit', cwd: process.cwd() });
      if (r.status !== 0) {
        console.log(chalk.yellow(`  optimize-meta exited ${r.status} for ${slug}`));
      }
    }
    console.log(chalk.green('\nMeta batch finished. Review the drafts; publish manually.'));
  } else if (!executeMeta) {
    console.log(chalk.dim('Tip: npm run intel-act -- --execute-meta   # draft-only meta for plan items'));
    console.log(chalk.dim('     npm run intel-act -- --type scale'));
  }
}

main().catch((err) => {
  console.error(chalk.red(err.message));
  process.exit(1);
});
