import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isDataPath, ledgerMarkdown, listLocalFiles, listSiteIds, planFilePull, planFilePush, type RemoteFile } from '../../site-data.js';

const remote = (sha: string, rev = 1): RemoteFile => ({ sha, rev, size: 1 });

describe('isDataPath', () => {
  it('takes AEO runs, analyses, scans, reports and every dated snapshot folder', () => {
    expect(isDataPath('aeo-runs/2026-12-15/answers.jsonl.gz')).toBe(true);
    expect(isDataPath('aeo-runs/2026-12-15/analysis/claims.json')).toBe(true);
    expect(isDataPath('aeo-scans/2026-12-15.json.gz')).toBe(true);
    expect(isDataPath('aeo-reports/2026-12-15.md')).toBe(true);
    expect(isDataPath('research/health-2026-12-15.md')).toBe(true);
    expect(isDataPath('seo-snapshots/2026-12-01.json')).toBe(true);
    expect(isDataPath('keyword-intel-snapshots/2026-09-14.json')).toBe(true);
    expect(isDataPath('app-store-snapshots/2026-10-20.json')).toBe(true);
  });
  it('takes the latest.json seeds the ontology reads', () => {
    expect(isDataPath('seo-snapshots/latest.json')).toBe(true);
    expect(isDataPath('aeo-runs/latest.json')).toBe(true);
  });
  it('leaves hand-edited inputs and loose files in git', () => {
    expect(isDataPath('ontology/maps/brands.json')).toBe(false);
    expect(isDataPath('aeo-curated-queries.json')).toBe(false);
    expect(isDataPath('queues/default.json')).toBe(false);
    expect(isDataPath('ontology/derived/graph.json')).toBe(false);
    expect(isDataPath('seo-snapshots/x.json.tmp')).toBe(false);
    expect(isDataPath('aeo-runs/../brand-kit.json')).toBe(false);
  });
});

describe('listLocalFiles and listSiteIds', () => {
  it('walks only the data folders of a site', () => {
    const root = mkdtempSync(join(tmpdir(), 'site-data-'));
    const site = join(root, 'sites', 'demo');
    for (const d of ['seo-snapshots', 'aeo-runs/2026-12-01-cloro', 'ontology/maps']) mkdirSync(join(site, d), { recursive: true });
    writeFileSync(join(site, 'site.config.ts'), 'export default {}');
    writeFileSync(join(site, 'seo-snapshots/2026-12-01.json'), '{}');
    writeFileSync(join(site, 'seo-snapshots/latest.json'), '{}');
    writeFileSync(join(site, 'aeo-runs/2026-12-01-cloro/run.json'), '{}');
    writeFileSync(join(site, 'ontology/maps/brands.json'), '[]');
    mkdirSync(join(root, 'sites', 'not-a-site'));
    expect(listLocalFiles(site)).toEqual(['aeo-runs/2026-12-01-cloro/run.json', 'seo-snapshots/2026-12-01.json', 'seo-snapshots/latest.json']);
    expect(listSiteIds(root)).toEqual(['demo']);
  });
});

describe('planFilePull', () => {
  it('fills a fresh clone and skips what is already the same', () => {
    expect(planFilePull(null, null, remote('r'))).toBe('write');
    expect(planFilePull('r', null, remote('r'))).toBe('none');
    expect(planFilePull('a', 'a', null)).toBe('none');
  });
  it('takes Neon’s copy when only Neon changed', () => {
    expect(planFilePull('a', 'a', remote('r', 2))).toBe('write');
  });
  it('never replaces a file changed here unless forced', () => {
    expect(planFilePull('b', 'a', remote('r', 2))).toBe('conflict');
    expect(planFilePull('b', null, remote('r'))).toBe('conflict');
    expect(planFilePull('b', 'a', remote('r', 2), true)).toBe('write');
  });
});

describe('planFilePush', () => {
  it('adds new files and skips identical ones', () => {
    expect(planFilePush('a', null, null)).toBe('write');
    expect(planFilePush('r', 'x', remote('r'))).toBe('none');
    expect(planFilePush(null, null, remote('r'))).toBe('none');
  });
  it('updates a file Neon still holds as this machine last synced it', () => {
    expect(planFilePush('b', 'a', remote('a', 3))).toBe('write');
  });
  it('never overwrites another machine’s change unless forced', () => {
    expect(planFilePush('b', 'a', remote('r', 4))).toBe('conflict');
    expect(planFilePush('b', null, remote('r'))).toBe('conflict');
    expect(planFilePush('b', 'a', remote('r', 4), true)).toBe('write');
  });
});

describe('ledgerMarkdown', () => {
  it('groups actions by status, suggested first, and escapes table cells', () => {
    const md = ledgerMarkdown('demo', [
      { id: 'a-2', status: 'done', tactic: 'fact-fix', title: 'Fix the price', target: 'https://x.test/pricing' },
      { id: 'a-1', status: 'suggested', driver: 'aeo+seo', tactic: 'list-row-pitch', priority: 'urgent-important', title: 'Pitch A | B', subject: 'rival:acme' },
    ]);
    expect(md.indexOf('## suggested (1)')).toBeLessThan(md.indexOf('## done (1)'));
    expect(md).toContain('| a-1 | AEO + SEO | list-row-pitch | urgent-important | Pitch A \\| B | rival:acme |');
    expect(md).toContain('2 actions');
  });
});
