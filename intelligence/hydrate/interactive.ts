import { createInterface } from 'node:readline';
import chalk from 'chalk';
import type { ArticleTarget } from './types.js';

function createRl() {
  return createInterface({
    input: process.stdin,
    output: process.stdout,
  });
}

function ask(rl: ReturnType<typeof createRl>, question: string): Promise<string> {
  return new Promise(resolve => rl.question(question, resolve));
}

function displayTargets(candidates: ArticleTarget[]): void {
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const simStr = c.similarity !== undefined ? ` (similarity: ${c.similarity.toFixed(2)})` : '';
    const themeTag = chalk.dim(`[${c.themeId}]`);
    const typeTag = chalk.cyan(`[${c.contentType}]`);
    console.log(`  ${chalk.bold(String(i + 1).padStart(2))}. ${typeTag} ${themeTag} ${c.questions}${simStr}`);
    const p = c.keywordScore?.primary;
    const labs = p
      ? `vol ${p.searchVolume ?? '—'} kd ${p.difficulty ?? '—'} ${p.intent ?? '?'}`
      : null;
    console.log(chalk.dim(`      keywords: ${c.keywords}${labs ? ` · ${labs}` : ''}`));
    if (c.mergedFrom?.length) {
      console.log(chalk.dim(`      merged ${c.mergedFrom.length} overlapping SERP target(s)`));
    }
  }
}

export async function interactiveSelect(
  candidates: ArticleTarget[],
  threshold: number,
): Promise<ArticleTarget[]> {
  console.log('');
  console.log(chalk.bold(`── Review ${candidates.length} article targets ──`));
  console.log('');

  if (candidates.length === 0) {
    console.log(chalk.dim('  No candidates generated.'));
    return [];
  }

  displayTargets(candidates);
  console.log('');

  const rl = createRl();

  try {
    const answer = await ask(rl, `  Add all ${candidates.length}? [Y/n/pick]: `);
    const trimmed = answer.trim().toLowerCase();

    if (trimmed === 'n' || trimmed === 'no') {
      console.log(chalk.dim('  Skipped.'));
      return [];
    }

    if (trimmed === 'pick' || trimmed === 'p') {
      const pickAnswer = await ask(rl, '  Enter numbers to keep (e.g. 1,2,4): ');
      const indices = pickAnswer
        .split(/[,\s]+/)
        .map(s => parseInt(s.trim(), 10) - 1)
        .filter(i => i >= 0 && i < candidates.length);
      const selected = indices.map(i => candidates[i]);
      console.log(chalk.green(`  Selected ${selected.length} entries.`));
      return selected;
    }

    // Default: accept all
    console.log(chalk.green(`  Adding all ${candidates.length} entries.`));
    return candidates;
  } finally {
    rl.close();
  }
}

export function dryRunPreview(candidates: ArticleTarget[]): void {
  console.log('');
  console.log(chalk.bold(`── ${candidates.length} article targets (dry-run) ──`));
  console.log('');

  if (candidates.length === 0) {
    console.log(chalk.dim('  No candidates generated.'));
    return;
  }

  displayTargets(candidates);
  console.log(chalk.dim('\n  (dry-run — nothing written)'));
}
