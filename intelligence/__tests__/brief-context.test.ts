import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildBriefMetrics,
  collectBriefContext,
  compareBriefMetrics,
  compareHistoricalSeoSnapshots,
  type BriefMetrics,
} from '../brief-context.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'brief-context-'));
  tempDirs.push(root);
  const siteDir = join(root, 'site');
  const runsDir = join(root, 'runs', 'example-site');
  mkdirSync(siteDir, { recursive: true });
  mkdirSync(runsDir, { recursive: true });
  const run = (name: string, startedAt: string) => {
    const dir = join(runsDir, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'README.md'), `# Run\n\nStarted: ${startedAt}\n`);
    return dir;
  };
  const file = (path: string, contents = 'report') => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, contents);
  };
  return { root, siteDir, runsDir, run, file };
}

describe('brief evidence selection', () => {
  it('uses fresh free sources and carries only the newest relevant paid sources', () => {
    const f = fixture();
    const current = f.run('current', '2026-09-28T12:00:00.000Z');
    const search = f.run('search', '2026-09-21T12:00:00.000Z');
    const full = f.run('full', '2026-09-14T12:00:00.000Z');
    const stale = f.run('stale', '2026-08-01T12:00:00.000Z');
    f.file(join(current, 'reports/ontology/derived/decisions.md'));
    f.file(join(current, 'steps/01-health.txt'));
    f.file(join(current, 'steps/02-ai-referrals.txt'));
    f.file(join(search, 'steps/17-keyword-intel.txt'));
    f.file(join(full, 'steps/17-keyword-intel.txt'));
    f.file(join(full, 'steps/20-competitor-content.txt'));
    f.file(join(full, 'steps/01-health.txt'));
    f.file(join(full, 'reports/aeo-reports/scan.md'));
    f.file(join(full, 'intel-brief.md'));
    f.file(join(stale, 'steps/21-reddit.txt'));

    const context = collectBriefContext(current, f.siteDir, new Date('2026-09-28T15:00:00.000Z'));
    expect(context.sources.map((s) => s.label)).toEqual(expect.arrayContaining([
      'reports/ontology/derived/decisions.md',
      'steps/01-health.txt',
      'steps/02-ai-referrals.txt',
      'search/steps/17-keyword-intel.txt',
      'full/steps/20-competitor-content.txt',
      'full/reports/aeo-reports/scan.md',
    ]));
    expect(context.sources.some((s) => s.label === 'full/steps/17-keyword-intel.txt')).toBe(false);
    expect(context.sources.some((s) => s.label === 'full/steps/01-health.txt')).toBe(false);
    expect(context.sources.some((s) => s.label === 'stale/steps/21-reddit.txt')).toBe(false);
    expect(context.priorBrief?.path).toBe(join(full, 'intel-brief.md'));
    expect(context.excluded.some((value) => value.includes('stale'))).toBe(true);
    expect(context.paidProducers.find((source) => source.script === 'keyword-intel')?.state).toBe('carried');
    expect(context.paidProducers.find((source) => source.script === 'reddit')?.state).toBe('missing');
  });

  it('ignores failed paid steps in a prior run and uses the last successful output', () => {
    const f = fixture();
    const current = f.run('current', '2026-09-28T12:00:00.000Z');
    const failed = f.run('failed', '2026-09-21T12:00:00.000Z');
    const successful = f.run('successful', '2026-09-14T12:00:00.000Z');
    f.file(join(current, 'reports/ontology/derived/decisions.md'));
    f.file(join(failed, 'steps/17-keyword-intel.txt'), 'partial output');
    f.file(join(failed, 'reports/aeo-reports/partial.md'), 'partial report');
    f.file(join(failed, 'manifest.json'), JSON.stringify({
      startedAt: '2026-09-21T12:00:00.000Z',
      steps: [
        { script: 'keyword-intel', status: 'failed' },
        { script: 'aeo-monitor', status: 'failed' },
      ],
    }));
    f.file(join(successful, 'steps/17-keyword-intel.txt'), 'complete output');
    f.file(join(successful, 'manifest.json'), JSON.stringify({
      startedAt: '2026-09-14T12:00:00.000Z',
      steps: [{ script: 'keyword-intel', status: 'ran' }],
    }));

    const context = collectBriefContext(current, f.siteDir, new Date('2026-09-28T15:00:00.000Z'));
    expect(context.sources.some((source) => source.path === join(failed, 'steps/17-keyword-intel.txt'))).toBe(false);
    expect(context.sources.some((source) => source.path === join(failed, 'reports/aeo-reports/partial.md'))).toBe(false);
    expect(context.sources.some((source) => source.path === join(successful, 'steps/17-keyword-intel.txt'))).toBe(true);
    expect(context.excluded).toContain('failed/17-keyword-intel.txt: step did not succeed');
    expect(context.excluded).toContain('failed/reports/aeo-reports/partial.md: producing step did not succeed');
  });

  it('carries the newest recent manual ChatGPT observation without changing AEO panel counts', () => {
    const f = fixture();
    const current = f.run('current', '2026-09-29T12:00:00.000Z');
    const recent = f.run('recent', '2026-09-28T12:00:00.000Z');
    const older = f.run('older', '2026-09-21T12:00:00.000Z');
    f.file(join(current, 'reports/ontology/derived/decisions.md'));
    f.file(join(recent, 'reports/research/aeo-live-chatgpt-2026-09-28.md'));
    f.file(join(older, 'reports/research/aeo-live-chatgpt-2026-09-21.md'));
    const context = collectBriefContext(current, f.siteDir, new Date('2026-09-29T15:00:00.000Z'));
    const observations = context.sources.filter((source) => source.label.includes('aeo-live-chatgpt-'));
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({ origin: 'carried', label: 'recent/reports/research/aeo-live-chatgpt-2026-09-28.md' });
  });
});

describe('brief progress metrics', () => {
  it('finds historical SEO movement without a prior brief and exposes overlap', () => {
    const f = fixture();
    f.file(join(f.siteDir, 'seo-snapshots/2026-08-07_2026-09-03.json'), JSON.stringify({
      meta: { window: { startDate: '2026-08-07', endDate: '2026-09-03' } },
      organicTotals: { sessions: 249, keyEventRate: 0.3253012048192771 },
    }));
    const current: BriefMetrics = {
      schemaVersion: 1, siteId: 'example-site', runStartedAt: '2026-09-28T12:00:00Z',
      seo: { window: { id: 'current', startDate: '2026-08-30', endDate: '2026-09-26' }, organicSessions: 287, organicKeyEventRate: 0.23344947735191637, pages: {} },
    };
    const history = compareHistoricalSeoSnapshots(f.siteDir, current);
    expect(history?.overlapDays).toBe(5);
    expect(history?.organicSessions).toMatchObject({ prior: 249, current: 287, delta: 38 });
    expect(history?.organicKeyEventRate?.delta).toBeCloseTo(-0.09185, 4);
  });

  it('records current SEO snapshot metrics per page', () => {
    const f = fixture();
    const run = f.run('current', '2026-09-28T12:00:00.000Z');
    f.file(join(f.siteDir, 'seo-snapshots/latest.json'), JSON.stringify({
      meta: { generatedAt: '2026-09-28T12:05:00Z', window: { id: '2026-09-01_2026-09-27', startDate: '2026-09-01', endDate: '2026-09-27' } },
      pages: [{ page: { id: 'espresso-guide' }, gsc: { impressions: 100, clicks: 2, ctr: 0.02, position: 8 } }],
      organicTotals: { sessions: 25, keyEventRate: 0.12 },
    }));
    const metrics = buildBriefMetrics(run, f.siteDir, 'example-site');
    expect(metrics.seo?.pages['espresso-guide'].clicks).toBe(2);
  });

  it('labels overlapping windows and refuses a progress verdict when the window has not advanced', () => {
    const prior: BriefMetrics = {
      schemaVersion: 1, siteId: 'example-site', runStartedAt: '2026-09-21T12:00:00Z',
      seo: { window: { id: 'old', startDate: '2026-08-25', endDate: '2026-09-20' }, organicSessions: 20, organicKeyEventRate: 0.1, pages: { 'espresso-guide': { impressions: 100, clicks: 1, ctr: 0.01, position: 8 } } },
    };
    const current: BriefMetrics = {
      schemaVersion: 1, siteId: 'example-site', runStartedAt: '2026-09-28T12:00:00Z',
      seo: { window: { id: 'new', startDate: '2026-09-01', endDate: '2026-09-27' }, organicSessions: 25, organicKeyEventRate: 0.12, pages: { 'espresso-guide': { impressions: 110, clicks: 2, ctr: 2 / 110, position: 8 } } },
    };
    const compared = compareBriefMetrics(current, prior, 'previous');
    expect(compared.state).toBe('compared');
    expect(compared.seoWindows?.overlapDays).toBe(20);
    expect(compared.notes).toContain('SEO windows overlap; changes are directional and do not measure a clean before/after effect.');
    expect(compared.changes.find((change) => change.metric === 'Organic sessions')?.delta).toBe(5);
    current.seo!.window = prior.seo!.window;
    expect(compareBriefMetrics(current, prior).state).toBe('no-new-data');
  });
});
