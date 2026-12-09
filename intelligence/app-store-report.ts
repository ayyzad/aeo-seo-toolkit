/**
 * Markdown for `npm run app-store`. Input is exactly the snapshot the command
 * writes, so a report can be re-rendered from any dated file.
 */

import type { Proportion } from '../shared/seo/proportion.js';
import type { CountRow, SourceRow } from './app-store-lib.js';

export interface AppStoreSeed {
  siteName: string;
  app: { appId: string; name: string; bundleId: string };
  manifest: {
    runId: string;
    generatedAt: string;
    gitSha: string | null;
    command: string;
    window: { start: string; end: string; today: string };
    reports: Array<{
      name: string;
      state: 'ok' | 'failed' | 'missing';
      instances: number;
      rows: number;
      /** Days in the window delivered by more than one instance, read once. */
      repeatedDays?: number;
      /** Days in the window a later instance restated (Apple's corrections); the latest was read. Information only. */
      conflictingDays?: string[];
      detail?: string;
    }>;
    totalMs: number;
  };
  health: 'ok' | 'degraded';
  gaps: string[];
  missingDays: string[];
  sources: SourceRow[];
  totals: { firstTimeDownloads: number; redownloads: number; impressions: number; productPageViews: number };
  territories: CountRow[];
  referrers: Array<{ source: string; referrer: string; firstTimeDownloads: number }> | null;
  daily: Array<{ date: string; bySource: Record<string, number>; total: number }>;
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const rate = (p: Proportion | null) => (!p || p.n === 0 ? 'n/a' : `${pct(p.rate)} [${pct(p.low)}–${pct(p.high)}, n=${p.n}]`);
const share = (k: number, total: number) => (total > 0 ? pct(k / total) : 'n/a');

/** The organic lever behind each App Store source, in plain words. */
const LEVER: Record<string, string> = {
  'App Store search': 'ASO: app name, subtitle, keyword field, ratings',
  'App Store browse': 'Featuring, categories, charts, in-app events',
  'Web referrer': 'The website and anything linking to the store page',
  'App referrer': 'Links inside other apps (social, messaging, in-app shares)',
};

export function renderAppStoreReport(s: AppStoreSeed): string {
  const t = s.totals;
  const L: string[] = [];
  L.push(`# ${s.siteName} — App Store sources`);
  L.push('');
  L.push(
    `**Window:** ${s.manifest.window.start} → ${s.manifest.window.end} · **App:** ${s.app.name} (\`${s.app.bundleId}\`) · ` +
      `**Source:** App Store Connect Analytics Reports · **Run health:** ${s.health} · **Generated:** ${s.manifest.generatedAt.slice(0, 16).replace('T', ' ')} UTC by \`${s.manifest.command}\``,
  );
  L.push('');
  for (const g of s.gaps) L.push(`> ⚠️ ${g}`);
  if (s.gaps.length) L.push('');

  const top = s.sources.filter((r) => r.firstTimeDownloads > 0);
  L.push('# Key findings', '');
  L.push(`1. **${t.firstTimeDownloads} first-time downloads** (${t.redownloads} redownloads by people who had the app before).`);
  if (top[0]) {
    L.push(`2. **${top[0].source} brings ${share(top[0].firstTimeDownloads, t.firstTimeDownloads)} of them** (${top[0].firstTimeDownloads}).`);
  }
  const search = s.sources.find((r) => r.source === 'App Store search');
  if (search?.pageConversion && search.pageConversion.n > 0) {
    L.push(`3. **App Store search:** ${search.impressions} impressions → ${search.productPageViews} product page views → ${search.firstTimeDownloads} downloads (page conversion ${rate(search.pageConversion)}).`);
  }
  L.push('');

  L.push('# By source', '');
  L.push('| Source | First-time downloads | Share | Redownloads | Impressions | Product page views | Download ÷ impression | Download ÷ page view | Lever |');
  L.push('|---|---|---|---|---|---|---|---|---|');
  for (const r of s.sources) {
    L.push(
      `| ${r.source} | ${r.firstTimeDownloads} | ${share(r.firstTimeDownloads, t.firstTimeDownloads)} | ${r.redownloads} | ${r.impressions} | ${r.productPageViews} | ${rate(r.impressionConversion)} | ${rate(r.pageConversion)} | ${LEVER[r.source] ?? '—'} |`,
    );
  }
  L.push(`| **Total** | **${t.firstTimeDownloads}** | | **${t.redownloads}** | **${t.impressions}** | **${t.productPageViews}** | | | |`);
  L.push('');

  if (s.referrers) {
    L.push('# Referring websites and apps', '');
    const refTotal = s.sources
      .filter((r) => r.source === 'Web referrer' || r.source === 'App referrer')
      .reduce((a, r) => a + r.firstTimeDownloads, 0);
    const named = s.referrers.reduce((a, r) => a + r.firstTimeDownloads, 0);
    L.push(`Named referrers account for ${named} of ${refTotal} referred first-time downloads; Apple withholds the rest for privacy (small cells).`, '');
    if (s.referrers.length) {
      L.push('| Source | Referrer | First-time downloads |', '|---|---|---|');
      for (const r of s.referrers.slice(0, 20)) L.push(`| ${r.source} | ${r.referrer} | ${r.firstTimeDownloads} |`);
      L.push('');
    }
  }

  L.push('# By territory', '', '| Territory | First-time downloads |', '|---|---|');
  for (const r of s.territories) L.push(`| ${r.value} | ${r.firstTimeDownloads} |`);
  L.push('');

  const cols = SOURCE_COLUMNS.filter((c) => s.daily.some((d) => d.bySource[c]));
  L.push('# Daily first-time downloads', '');
  L.push(`| Date | ${[...cols, 'Total'].join(' | ')} |`, `|---|${[...cols, 'Total'].map(() => '---').join('|')}|`);
  for (const d of s.daily) {
    const missing = s.missingDays.includes(d.date);
    L.push(`| ${d.date} | ${[...cols.map((c) => (missing ? '…' : String(d.bySource[c] ?? 0))), missing ? '…' : String(d.total)].join(' | ')} |`);
  }
  L.push('');

  L.push('---', '', '## Caveats', '');
  L.push('1. **First-time downloads are Apple IDs, not accounts.** A first-time download that never signs up is still counted; your own accounts table is the account count.');
  L.push('2. **Conversion rates are a floor.** Apple\'s Unique Counts are unique per row (day × source × device …); summing them over a window counts a returning person more than once, which inflates the denominator.');
  L.push('3. **No search terms.** The Analytics Reports API does not expose the keywords behind App Store search; they are only in the App Store Connect UI and Apple Search Ads.');
  L.push('4. **Late data.** Apple completes downloads within two days and discovery within three. A day with no rows yet is `…`, never 0, and makes the run degraded.');
  L.push('5. **Web referrer is not only our site.** It is any Safari page that led to the product page — your own website, a tracked link, Reddit, a blog. Named referrers (Detailed report) say which, when Apple releases the cell.');
  L.push('');

  L.push('## Run', '', '| Report | State | Instances | Rows | Detail |', '|---|---|---|---|---|');
  for (const r of s.manifest.reports) L.push(`| ${r.name} | ${r.state} | ${r.instances} | ${r.rows} | ${r.detail ?? ''} |`);
  L.push('', `Run \`${s.manifest.runId}\` · git \`${s.manifest.gitSha ?? 'n/a'}\` · ${(s.manifest.totalMs / 1000).toFixed(1)}s`, '');
  return L.join('\n');
}

const SOURCE_COLUMNS = ['App Store search', 'App Store browse', 'Web referrer', 'App referrer', 'Unavailable'];
