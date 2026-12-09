#!/usr/bin/env tsx
/** Build a cross-source attribution report from the saved producer snapshots (Singular, App Store Connect, paid). Optional: absent sources read as missing. */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULT_SITE_ID } from '../safe-args.js';
import { getSite, getSiteDir } from '../../shared/sites/registry.js';
import { renderAttributionReport, type AppStoreAttribution, type SingularAttribution } from '../attribution-report.js';

const { values: args } = parseArgs({ options: { site: { type: 'string' } }, strict: true });
const site = getSite((args.site as string | undefined) || DEFAULT_SITE_ID);
const siteDir = getSiteDir(site.id);

function latestSnapshot<T extends { manifest: { generatedAt: string; window: { end: string } } }>(folder: string): T | undefined {
  const dir = join(siteDir, folder);
  if (!existsSync(dir)) return undefined;
  const snapshots = readdirSync(dir)
    .filter((name) => name.endsWith('.json') && name !== 'latest.json')
    .flatMap((name) => {
      try {
        const data = JSON.parse(readFileSync(join(dir, name), 'utf8')) as T;
        return data.manifest?.generatedAt ? [data] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.manifest.window.end.localeCompare(a.manifest.window.end) || b.manifest.generatedAt.localeCompare(a.manifest.generatedAt));
  return snapshots[0];
}

const singular = latestSnapshot<SingularAttribution>('singular-snapshots');
const appStore = latestSnapshot<AppStoreAttribution>('app-store-snapshots');
const singularPaid = latestSnapshot<{ manifest: { generatedAt: string; window: { start: string; end: string } }; totals: { cost: number; costCampaigns: number; cpiCampaigns: number; cleanCacCampaigns: number } }>('singular-paid-snapshots');
const researchDir = join(siteDir, 'research');
const paidFile = existsSync(researchDir)
  ? readdirSync(researchDir).filter((name) => /^paid-analysis-\d{4}-\d{2}-\d{2}\.md$/.test(name)).sort().at(-1)
  : undefined;
const paidReport = paidFile ? { path: join(researchDir, paidFile), content: readFileSync(join(researchDir, paidFile), 'utf8') } : undefined;

const generatedAt = new Date().toISOString();
const markdown = renderAttributionReport({ siteName: site.displayName, generatedAt, singular, appStore, paidReport,
  singularPaid: singularPaid ? { ...singularPaid, path: join(researchDir, `singular-paid-${singularPaid.manifest.window.start}_${singularPaid.manifest.window.end}.md`) } : undefined });
mkdirSync(researchDir, { recursive: true });
const output = join(researchDir, `attribution-${generatedAt.slice(0, 10)}.md`);
writeFileSync(output, markdown);
console.log(`Wrote ${output}`);
console.log(`Sources: Singular ${singular?.health ?? 'missing'}; App Store ${appStore?.health ?? 'missing'}; paid ${paidReport ? 'available' : 'missing'}; Singular campaign return ${singularPaid ? 'available' : 'missing'}`);
