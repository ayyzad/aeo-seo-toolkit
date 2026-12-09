import { describe, expect, it } from 'vitest';
import { renderAttributionReport, type AppStoreAttribution, type SingularAttribution } from '../attribution-report.js';
import { BREWLINE_CATALOG } from './fixtures/brewline-attribution.js';

const EVENT_CATALOG = BREWLINE_CATALOG.events;

const registered = (value: number) => [
  { event: EVENT_CATALOG.find((e) => e.key === 'registration')!, cells: [{ period: '7d' as const, value, rate: null, perInstall: null, mature: false }] },
];

const singular: SingularAttribution = {
  manifest: { generatedAt: '2026-09-28T12:00:00Z', window: { start: '2026-09-17', end: '2026-09-27' }, thresholds: { serverAttributionFrom: '2026-09-23' } },
  health: 'ok', websiteInstalls: 10, organicInstalls: 342,
  activation: { organic: registered(61) },
  split: { website: [{ channel: 'google', clicks: 19, installs: 1, registrations: 1 }], otherSources: [{ source: 'Organic', installs: 342 }] },
  funnel: { rows: [{ channel: 'google', newUsers: 67, storeTaps: 12, clicks: 19, installs: 1, registrations: 1 }] },
};

const appStore: AppStoreAttribution = {
  manifest: { generatedAt: '2026-09-28T12:00:00Z', window: { start: '2026-08-29', end: '2026-09-25' } },
  health: 'degraded', missingDays: Array.from({ length: 25 }, (_, i) => new Date(Date.UTC(2026, 7, 29 + i)).toISOString().slice(0, 10)),
  totals: { firstTimeDownloads: 38, redownloads: 17 },
  sources: [{ source: 'App Store search', firstTimeDownloads: 18, redownloads: 12 }],
  referrers: [],
  daily: [{ date: '2026-09-23', total: 4 }, { date: '2026-09-24', total: 10 }, { date: '2026-09-25', total: 24 }],
};

describe('attribution report', () => {
  it('keeps install and download units separate and refuses unsupported CAC or SEO attribution', () => {
    const report = renderAttributionReport({
      siteName: 'Brewline', generatedAt: '2026-09-28T15:00:00Z', singular, appStore,
      paidReport: { path: 'paid-analysis.md', content: 'Total measured Google Ads spend: $1085.05\n| 2026-07 | 1 | 1 | 1 | $20.05 | x |' },
    });
    expect(report).toContain('10 website-attributed installs');
    expect(report).toContain('Organic bucket recorded 342 installs, of which **61 registered as new accounts**');
    expect(report).toContain('Use registrations, not installs, as the organic new-user count');
    expect(report).not.toContain('352');
    expect(report).toContain('38 first-time downloads');
    expect(report).toContain('2026-09-23 to 2026-09-25');
    expect(report).toContain('25 day(s) are missing, not zero');
    expect(report).toContain('cannot be called SEO installs');
    expect(report).toContain('Campaign CAC / paid install ROAS is unavailable');
    expect(report).not.toContain('390 installs');
  });

  it('refuses to call Organic installs new users when the snapshot has no registration count', () => {
    const report = renderAttributionReport({ siteName: 'Brewline', generatedAt: '2026-09-28T15:00:00Z', singular: { ...singular, activation: undefined } });
    expect(report).toContain('Organic bucket recorded 342 installs, but the snapshot carries no registration count');
    expect(report).toContain('this is not a new-user count');
    expect(report).not.toContain('registered as new accounts');
  });

  it('labels absent sources unknown rather than zero', () => {
    const report = renderAttributionReport({ siteName: 'Brewline', generatedAt: '2026-09-28T15:00:00Z' });
    expect(report).toContain('Install attribution by website source is unknown');
    expect(report).toContain('First-time downloads by acquisition surface are unknown');
  });

  it('uses the matching Singular campaign window when a combined report exists', () => {
    const report = renderAttributionReport({
      siteName: 'Brewline', generatedAt: '2026-09-28T15:00:00Z', singular,
      paidReport: { path: 'paid-analysis.md', content: 'Total measured Google Ads spend: $1085.05' },
      singularPaid: { manifest: { generatedAt: '2026-09-28T16:00:00Z', window: { start: '2026-09-17', end: '2026-09-27' } },
        totals: { cost: 0, costCampaigns: 0, cpiCampaigns: 0, cleanCacCampaigns: 0 }, path: 'singular-paid.md' },
    });
    expect(report).toContain('0.00 in account-currency spend across 0 campaign(s)');
    expect(report).toContain('Historical GA4 costs belong to a different window');
    expect(report).not.toContain('$1085.05 of historical Google Ads spend');
  });
});
