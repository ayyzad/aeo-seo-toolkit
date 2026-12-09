import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleData, ContentBrief, StageContext } from '../../../shared/pipeline/types.js';

// The site folder is a temp directory, so drafts land there instead of in the repo.
const paths = vi.hoisted(() => ({ root: '' }));
vi.mock('../../../shared/sites/registry.js', () => ({
  getSiteDir: (id: string) => `${paths.root}/${id}`,
}));

// One in-memory article row stands in for SQLite.
let row: ArticleData;
vi.mock('../../../shared/db.js', () => ({
  getArticle: vi.fn(() => row),
  updateArticle: vi.fn((_site: string, _id: number, updates: Partial<ArticleData>) => {
    row = { ...row, ...updates };
  }),
}));
vi.mock('../../../shared/lib/queue.js', () => ({
  listQueue: vi.fn(() => [{ keywords: 'espresso pump pressure', contentType: 'guides', clusterRole: 'spoke', audience: 'both', angle: 'Pull one shot at three pressures' }]),
  listDone: vi.fn(() => []),
}));

const { runHandoff } = await import('../handoff.js');
const { runRewrite, RewritePending } = await import('../rewrite.js');

const brief = {
  title: 'What is a 9 bar pump',
  targetKeyword: 'espresso pump pressure',
  lsiKeywords: [],
  excerpt: 'Draft excerpt',
  headingOutline: ['What bar means'],
  uniqueAngle: 'A side-by-side shot',
  competitorGaps: [],
  citableFacts: [],
  serpIntent: 'Definition',
  serpCategory: 'informational',
  clusterId: null,
  clusterRole: 'spoke',
  siblingContext: [],
} as ContentBrief;

const draft = [
  '## What bar means',
  'Bar is the unit that measures how hard the pump pushes water through the coffee puck.',
  'A machine reads the pressure at the group head, and the shot is pulled once the puck is wet and the gauge settles.',
  'The extraction then runs for about thirty seconds before the machine stops and returns the cup to the barista.',
].join('\n\n');

const rewrite = [
  '## What bar means',
  'When Brewline tests a new pump it pulls the same shot three times and tastes all of them side by side.',
  'Nine bar wins most mornings, twelve gets harsh, six is thin, and the number on the box matters far less than that.',
  'Nobody on the team trusts a spec sheet until the cup agrees with it, which is the whole point of the test.',
].join('\n\n');

let root: string;
const ctx = (acceptRetained = false) =>
  ({
    run: { id: 7, site: 'brewline', type: 'guides', keywords: 'espresso pump pressure', clusterId: null, clusterRole: 'spoke' },
    site: { id: 'brewline', draftsDir: 'drafts' },
    options: { verbose: false, acceptRetained },
  }) as unknown as StageContext;

function setStatus(status: string, body?: string) {
  const path = row.draftPath!;
  let text = readFileSync(path, 'utf-8').replace(/^status: .*$/m, `status: ${status}`);
  if (body !== undefined) text = text.slice(0, text.lastIndexOf('%%') + 2) + `\n\n${body}\n`;
  writeFileSync(path, text);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'drafts-'));
  paths.root = root;
  row = { runId: 7, brief, articleMarkdown: draft } as ArticleData;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('handoff and rewrite', () => {
  it('writes the draft with its plan, then waits while the status is draft', async () => {
    await runHandoff(ctx());
    expect(row.draftPath).toBe(join(root, 'brewline', 'drafts', 'What is a 9 bar pump (run 7).md'));
    expect(row.draftMarkdown).toBe(draft);
    expect(readFileSync(row.draftPath!, 'utf-8')).toContain('Pull one shot at three pressures');
    await expect(runRewrite(ctx())).rejects.toBeInstanceOf(RewritePending);
  });

  it('never overwrites a draft file that already exists', async () => {
    await runHandoff(ctx());
    setStatus('draft', rewrite);
    row = { ...row, draftPath: null };
    await runHandoff(ctx());
    expect(readFileSync(row.draftPath!, 'utf-8')).toContain('Brewline tests a new pump');
  });

  it('takes the rewritten body and the edited title once marked ready', async () => {
    await runHandoff(ctx());
    setStatus('ready', rewrite);
    writeFileSync(row.draftPath!, readFileSync(row.draftPath!, 'utf-8').replace(/^title: .*$/m, 'title: Nine bar, from someone who pulls the shots'));
    await runRewrite(ctx());
    expect(row.articleMarkdown).toBe(rewrite);
    expect(row.brief!.title).toBe('Nine bar, from someone who pulls the shots');
    expect(row.brief!.excerpt).toBe('Draft excerpt');
  });

  it('finds the draft after it was renamed inside the drafts folder', async () => {
    await runHandoff(ctx());
    setStatus('ready', rewrite);
    const moved = join(root, 'brewline', 'drafts', 'renamed.md');
    renameSync(row.draftPath!, moved);
    await runRewrite(ctx());
    expect(row.draftPath).toBe(moved);
  });

  it('refuses a rewrite that names a company on the site\'s never-name list', async () => {
    const strict = () => {
      const c = ctx();
      return { ...c, site: { ...c.site, neverName: ['Steamwell'] } } as StageContext;
    };
    await runHandoff(ctx());
    setStatus('ready', rewrite.replace('the same shot', 'the same shot, unlike Steamwell'));
    await expect(runRewrite(strict())).rejects.toThrow(/names Steamwell/);

    setStatus('ready', rewrite);
    writeFileSync(row.draftPath!, readFileSync(row.draftPath!, 'utf-8').replace(/^title: .*$/m, 'title: Steamwell, explained'));
    await expect(runRewrite(strict())).rejects.toThrow(/names Steamwell/);

    writeFileSync(row.draftPath!, readFileSync(row.draftPath!, 'utf-8').replace(/^title: .*$/m, 'title: The big machine makers, explained'));
    await runRewrite(strict());
    expect(row.articleMarkdown).toBe(rewrite);
  });

  it('refuses a body that is still the LLM draft, unless told it is deliberate', async () => {
    await runHandoff(ctx());
    setStatus('ready');
    await expect(runRewrite(ctx())).rejects.toThrow(/word for word/);
    await runRewrite(ctx(true));
    expect(row.articleMarkdown).toBe(draft);
  });
});
