import { describe, expect, it } from 'vitest';
import { insertBriefVisuals, parseHealthWeeks } from '../brief-visuals.js';
import type { BriefComparison, BriefMetrics } from '../brief-context.js';

const report = `1. Weekly Trends
  Week               Imp  Clicks     CTR     Pos
  ──────────────────────────────────────────────
  2026-08-30        2769      58    2.1%    10.2
  2026-09-06        3243      49    1.5%     8.4 ▲ imp  ▼ clicks
  2026-09-13        3205      34    1.1%     8.5 ▼ imp  ▼ clicks
  2026-09-20        2541      45    1.8%     7.6  (6d, in progress)

2. Top Pages by Clicks`;

const metrics: BriefMetrics = {
  schemaVersion: 1,
  siteId: 'example-site',
  runStartedAt: '2026-09-28T13:18:49.236Z',
  seo: {
    window: { id: '2026-08-30_2026-09-26', startDate: '2026-08-30', endDate: '2026-09-26' },
    organicSessions: 287,
    organicKeyEventRate: 0.23344947735191637,
    pages: {},
  },
};

describe('Brief figures', () => {
  it('extracts measured weekly values and marks the incomplete week', () => {
    const weeks = parseHealthWeeks(report);
    expect(weeks).toHaveLength(4);
    expect(weeks[2]).toMatchObject({ week: '2026-09-13', clicks: 34, ctr: 1.1, partial: false });
    expect(weeks[3]).toMatchObject({ week: '2026-09-20', ctr: 1.8, partial: true });
  });

  it('adds a source-backed snapshot table and a weekly table to a baseline brief', () => {
    const comparison: BriefComparison = { state: 'baseline', notes: [], changes: [] };
    const output = insertBriefVisuals('# Brief\n\n## Since the prior brief\nNone.', metrics, comparison, { id: 'S07', content: report });
    expect(output).toContain('## Measured snapshot');
    expect(output).toContain('| Organic key-event rate | 23.3% |  |');
    expect(output).toContain('| 2026-09-13 | 3205 | 34 | 1.1% | complete |');
    expect(output).toContain('| 2026-09-20 | 2541 | 45 | 1.8% | partial |');
    expect(output).toContain('compare complete weeks only');
    expect(output).toContain('[S07]');
    expect(output).not.toContain('```');
  });

  it('shows older source history even when no earlier brief exists', () => {
    const comparison: BriefComparison = { state: 'baseline', notes: [], changes: [] };
    const history = {
      priorSnapshotPath: 'seo-snapshots/old.json',
      priorWindow: { startDate: '2026-08-07', endDate: '2026-09-03' },
      currentWindow: { startDate: '2026-08-30', endDate: '2026-09-26' },
      overlapDays: 5,
      organicSessions: { prior: 249, current: 287, delta: 38 },
      organicKeyEventRate: { prior: 0.3253, current: 0.2334, delta: -0.0919 },
    };
    const monthly = `${report}\n\nMonthly history (by session source — one definition across the whole window):\n    2026-07    6 sess █████ 0%\n    2026-08   16 sess █████ 63%\n    2026-09   31 sess █████ 29% (partial month)\n\n    5 early month(s) show no rate:`;
    const output = insertBriefVisuals('# Brief\n\n## Executive readout\n\nSummary.\n\n## Since the prior brief\nNone.', metrics, comparison, { id: 'S07', content: monthly }, history);
    expect(output).toContain('249 → 287 (+38)');
    expect(output).toContain('32.5% → 23.3% (-9.2 percentage points)');
    expect(output).toContain('| Organic sessions | 287 | +38 |');
    expect(output).toContain('| Organic key-event rate | 23.3% | -9.2 pp |');
    expect(output).toContain('Latest 28 days (Aug 30–Sep 26, 2026) vs earlier 28 days (Aug 7–Sep 3, 2026); 5-day overlap');
    expect(output).toContain('They overlap by 5 days');
    expect(output).toContain('## Longer GA4 view: AI referrals');
    expect(output).toContain('| 2026-09 | 31 | partial |');
    expect(output).toContain('| 2026-08 | 16 | complete |');
    expect(output.indexOf('## Executive readout')).toBeLessThan(output.indexOf('## Measured snapshot'));
  });

  it('labels a prior-brief comparison with both measured windows', () => {
    const comparison: BriefComparison = {
      state: 'compared', notes: [],
      seoWindows: {
        prior: { startDate: '2026-08-07', endDate: '2026-09-03' },
        current: { startDate: '2026-08-30', endDate: '2026-09-26' },
        overlapDays: 5,
      },
      changes: [{ metric: 'Organic sessions', before: 249, after: 287, delta: 38, unit: 'sessions' }],
    };
    const output = insertBriefVisuals('# Brief\n\n## Executive readout\n\nSummary.', metrics, comparison);
    expect(output).toContain('Latest 28 days (Aug 30–Sep 26, 2026) vs prior brief 28 days (Aug 7–Sep 3, 2026); 5-day overlap');
  });
});
