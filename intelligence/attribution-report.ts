/** Cross-source acquisition readout. Keep each source's unit and window intact. */

import { registeredWithin7d, type ActivationRow } from './singular-analytics.js';

export interface SingularAttribution {
  manifest: { generatedAt: string; window: { start: string; end: string }; thresholds?: { serverAttributionFrom?: string; sdkLiveFrom?: string } };
  health: string;
  websiteInstalls: number;
  organicInstalls: number | null;
  /** Saved cohort tables; Organic "Registered" is the organic new-user count. */
  activation?: { website?: ActivationRow[] | null; organic?: ActivationRow[] | null };
  split: {
    website: Array<{ channel: string; clicks: number; installs: number; registrations: number | null }>;
    otherSources: Array<{ source: string; installs: number }>;
  };
  funnel?: { rows: Array<{ channel: string; newUsers: number; storeTaps: number; clicks: number; installs: number; registrations: number | null }> };
  gaps?: string[];
}

export interface AppStoreAttribution {
  manifest: { generatedAt: string; window: { start: string; end: string } };
  health: string;
  missingDays: string[];
  totals: { firstTimeDownloads: number; redownloads: number };
  sources: Array<{ source: string; firstTimeDownloads: number; redownloads: number }>;
  referrers: Array<{ source?: string }> | null;
  daily?: Array<{ date: string; total: number }>;
  gaps?: string[];
}

export interface AttributionInput {
  siteName: string;
  generatedAt: string;
  singular?: SingularAttribution;
  appStore?: AppStoreAttribution;
  paidReport?: { path: string; content: string };
  singularPaid?: { manifest: { generatedAt: string; window: { start: string; end: string } }; totals: { cost: number; costCampaigns: number; cpiCampaigns: number; cleanCacCampaigns: number }; path: string };
}

function span(start: string, end: string): string {
  return `${start} to ${end}`;
}

export function renderAttributionReport(input: AttributionInput): string {
  const { singular, appStore, paidReport, singularPaid } = input;
  const lines = [
    `# ${input.siteName} — Acquisition attribution`,
    '',
    `Generated ${input.generatedAt}. Singular installs, App Store first-time downloads, and GA4 store taps are different measures; do not add or reconcile them as one total.`,
    '',
    '## Source coverage',
    '',
    '| Source | Window | Status | What it measures |',
    '| --- | --- | --- | --- |',
    singular
      ? `| Singular | ${span(singular.manifest.window.start, singular.manifest.window.end)} | ${singular.health}; saved ${singular.manifest.generatedAt.slice(0, 10)} | Tracked installs and website link clicks by first non-direct website source |`
      : '| Singular | unavailable | missing | No confirmed source-attributed install count |',
    appStore
      ? `| App Store Connect | ${span(appStore.manifest.window.start, appStore.manifest.window.end)} | ${appStore.health}; ${appStore.missingDays.length} missing day(s); saved ${appStore.manifest.generatedAt.slice(0, 10)} | First-time downloads by App Store acquisition surface |`
      : '| App Store Connect | unavailable | missing | No first-time download count |',
    paidReport
      ? '| GA4 + imported Ads cost | historical; see paid report | available | Campaign spend and website store-button events, not installs |'
      : '| GA4 + imported Ads cost | unavailable | missing | No paid spend context |',
    singularPaid
      ? `| Singular combined campaigns | ${span(singularPaid.manifest.window.start, singularPaid.manifest.window.end)} | saved ${singularPaid.manifest.generatedAt.slice(0, 10)} | Campaign spend, attributed installs, optional revenue and backend clean users |`
      : '| Singular combined campaigns | unavailable | missing | No campaign-level return report |',
    '',
    '## Confirmed acquisition',
    '',
  ];

  const organicAccounts = registeredWithin7d(singular?.activation?.organic);
  if (singular) {
    const organic =
      singular.organicInstalls == null
        ? ''
        : organicAccounts
          ? ` Its Organic bucket recorded ${singular.organicInstalls} installs, of which **${organicAccounts.value} registered as new accounts** within 7 days${organicAccounts.mature ? '' : ' (cohort still maturing)'}. The rest are mostly existing users: Singular counts a device's first launch of an app build carrying its SDK as an install, so every update since the SDK shipped${singular.manifest.thresholds?.sdkLiveFrom ? ` (${singular.manifest.thresholds.sdkLiveFrom})` : ''} and every reinstall lands in Organic. Use registrations, not installs, as the organic new-user count.`
          : ` Its Organic bucket recorded ${singular.organicInstalls} installs, but the snapshot carries no registration count. Organic installs include existing users updating (the SDK shipped ${singular.manifest.thresholds?.sdkLiveFrom ?? 'earlier'}) or reinstalling, so this is not a new-user count.`;
    lines.push(
      `Singular recorded **${singular.websiteInstalls} website-attributed installs** during ${span(singular.manifest.window.start, singular.manifest.window.end)}.${organic} Singular “Organic” means no tracked click; it is **not** a count of Google organic-search installs.`,
      '',
      '| Website first non-direct source | GA4 new users | GA4 store taps | Singular link clicks | Singular installs | Registered within 7d* | Paid/organic status |',
      '| --- | ---: | ---: | ---: | ---: | ---: | --- |',
    );
    for (const row of singular.funnel?.rows ?? []) {
      if (row.clicks === 0 && row.installs === 0 && row.storeTaps === 0) continue;
      lines.push(`| ${row.channel} | ${row.newUsers} | ${row.storeTaps} | ${row.clicks} | ${row.installs} | ${row.registrations ?? '…'} | ${row.channel === 'direct' ? 'direct / unknown' : 'unresolved by source label'} |`);
    }
    lines.push(
      '',
      '*Seven-day registration cohorts can still mature. A GA4 store tap is an event, while a Singular install is an attributed app install. Direct link clicks that exceed store taps need investigation before using that funnel as a conversion rate.',
      '',
    );
    const otherSources = singular.split.otherSources.filter((row) => row.source !== 'Organic' && row.installs > 0);
    if (otherSources.length) lines.push(`Other Singular app-install sources: ${otherSources.map((row) => `${row.source} ${row.installs}`).join(', ')}. These are outside the website funnel.`, '');
    const serverFrom = singular.manifest.thresholds?.serverAttributionFrom;
    if (serverFrom && singular.manifest.window.start < serverFrom) {
      lines.push(`The website link began before server-side channel attribution on ${serverFrom}; earlier link clicks and installs can be undercounted.`, '');
    }
  } else {
    lines.push('No current or saved Singular snapshot is available. Install attribution by website source is unknown.', '');
  }

  if (appStore) {
    const availableDays = Math.max(0, Math.round((Date.parse(appStore.manifest.window.end) - Date.parse(appStore.manifest.window.start)) / 86_400_000) + 1 - appStore.missingDays.length);
    const observedDays = appStore.daily?.filter((row) => !appStore.missingDays.includes(row.date)).map((row) => row.date) ?? [];
    const observedWindow = observedDays.length ? span(observedDays[0], observedDays.at(-1)!) : 'dates unavailable';
    lines.push(
      `App Store Connect reports **${appStore.totals.firstTimeDownloads} first-time downloads** and **${appStore.totals.redownloads} redownloads** in the ${availableDays} available day(s) (${observedWindow}) of its requested ${span(appStore.manifest.window.start, appStore.manifest.window.end)} window. ${appStore.missingDays.length ? `The other ${appStore.missingDays.length} day(s) are missing, not zero.` : 'The requested window has no missing download days.'}`,
      '',
      '| App Store acquisition surface | First-time downloads | Redownloads |',
      '| --- | ---: | ---: |',
      ...appStore.sources.map((row) => `| ${row.source} | ${row.firstTimeDownloads} | ${row.redownloads} |`),
      '',
      `Named website/app referrers: ${appStore.referrers?.length ?? 0} reported. “Web referrer” includes any website or web link to the store; it cannot be assigned to our site or to a paid campaign without a named referrer.`,
      '',
    );
  } else {
    lines.push('No current or saved App Store Connect snapshot is available. First-time downloads by acquisition surface are unknown.', '');
  }

  lines.push('## Organic and paid assessment', '');
  if (singular) {
    const google = singular.split.website.find((row) => row.channel === 'google');
    lines.push(`**Organic:** Singular’s Organic new accounts${organicAccounts ? ` (${organicAccounts.value})` : ''} and App Store search/browse first-time downloads are measurable, but they represent different definitions and cannot be summed or treated as confirmed SEO installs. The website’s ${google?.installs ?? 0} google-labeled install(s) cannot be called SEO installs: the Singular channel uses source, not source plus medium or a paid click ID.`, '');
  }
  if (singularPaid) {
    lines.push(`**Paid:** Singular's combined campaign report found ${singularPaid.totals.cost.toFixed(2)} in account-currency spend across ${singularPaid.totals.costCampaigns} campaign(s) in ${span(singularPaid.manifest.window.start, singularPaid.manifest.window.end)}. CPI is available for ${singularPaid.totals.cpiCampaigns}; cost per backend clean user for ${singularPaid.totals.cleanCacCampaigns}. See the campaign report for cohort maturity, revenue coverage, and spend reconciliation. Historical GA4 costs belong to a different window and are not added here.`, '');
  } else if (paidReport) {
    const spend = paidReport.content.match(/Total measured Google Ads spend: \$([\d,.]+)/)?.[1];
    const lastSpendMonth = [...paidReport.content.matchAll(/^\|\s*(\d{4}-\d{2})\s*\|[^\n]*\|\s*\$[\d,.]+\s*\|/gm)].at(-1)?.[1];
    lines.push(`**Paid:** The paid report records ${spend ? `$${spend} of historical Google Ads spend` : 'historical Google Ads campaign spend'}${lastSpendMonth ? `, with the last monthly spend row in ${lastSpendMonth}` : ''}. ${singular ? `The Singular website-install window begins ${singular.manifest.window.start}.` : ''} GA4 paid campaign conversions are store-button events, not installs. Campaign CAC / paid install ROAS is unavailable until spend and attributed installs share a comparable window and campaign key.`, '');
  } else {
    lines.push('**Paid:** No paid-spend report is available. Campaign CAC and paid install ROAS are unavailable.', '');
  }
  lines.push(
    '## Measurement actions',
    '',
    '1. Tag website paid landings with utm_source, utm_medium, utm_campaign and stable utm_id; the tracked store link carries utm_id as Singular pcid. Validate a test click, install, and backend attribution row.',
    '2. Compare Singular spend with the ad platform export on the same campaign IDs and window; provide aggregate backend clean-user cohorts before reporting cost per clean user.',
    '3. Re-run App Store Connect after missing days backfill; use named referrers only when Apple supplies them. Treat privacy-suppressed cells as unknown.',
    '',
    '## Source files',
    '',
    singular ? `- Singular snapshot generated ${singular.manifest.generatedAt}; window ${span(singular.manifest.window.start, singular.manifest.window.end)}.` : '- Singular snapshot unavailable.',
    appStore ? `- App Store snapshot generated ${appStore.manifest.generatedAt}; window ${span(appStore.manifest.window.start, appStore.manifest.window.end)}.` : '- App Store snapshot unavailable.',
    paidReport ? `- Paid analysis: ${paidReport.path}.` : '- Paid analysis unavailable.',
    singularPaid ? `- Singular paid campaigns: ${singularPaid.path}.` : '- Singular paid campaign report unavailable.',
    '',
  );
  return lines.join('\n');
}
