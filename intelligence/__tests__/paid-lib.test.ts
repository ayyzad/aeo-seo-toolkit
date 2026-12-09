import { describe, it, expect } from 'vitest';
import {
  assertCostShape,
  judgeCampaign,
  buildChannelRates,
  organicBaseline,
  growthDuringSpend,
  qualityByMonth,
  parseMetaCsv,
  type CampaignPerf,
  type GrowthMonth,
} from '../paid-lib.js';
import { proportion } from '../../shared/seo/proportion.js';

describe('assertCostShape', () => {
  it('allows the two shapes GA4 reports cost correctly against', () => {
    expect(() => assertCostShape('campaign')).not.toThrow();
    expect(() => assertCostShape('campaign+date')).not.toThrow();
  });

  it('refuses yearMonth — the shape that inflated spend about 13x', () => {
    expect(() => assertCostShape('campaign+yearMonth')).toThrow(/yearMonth query inflated/);
    expect(() => assertCostShape('yearMonth')).toThrow();
  });
});

describe('judgeCampaign', () => {
  const baseline = proportion(230, 1052); // ~21.8%, the real non-paid baseline

  it('calls a campaign beating the baseline working', () => {
    // Campaign 2 - Low Income as it actually ran
    const c: CampaignPerf = { campaign: 'Low Income', cost: 658.23, clicks: 167, impressions: 1864, sessions: 156, convertingSessions: 59, keyEvents: 76 };
    const v = judgeCampaign(c, baseline);
    expect(v.verdict).toBe('working');
    expect(v.cpc).toBeCloseTo(3.94, 2);
    expect(v.costPerConversion).toBeCloseTo(11.16, 1);
  });

  it('flags spend that produced nothing', () => {
    const c: CampaignPerf = { campaign: 'Campaign #1', cost: 326.96, clicks: 743, impressions: 13403, sessions: 615, convertingSessions: 0, keyEvents: 0 };
    const v = judgeCampaign(c, baseline);
    expect(v.verdict).toBe('no-conversions');
    expect(v.costPerConversion).toBeNull();
  });

  it('refuses to judge a campaign with too few sessions', () => {
    const c: CampaignPerf = { campaign: 'new', cost: 50, clicks: 20, impressions: 500, sessions: 12, convertingSessions: 0, keyEvents: 0 };
    expect(judgeCampaign(c, baseline).verdict).toBe('too-early');
  });

  it('only calls a campaign underperforming when the gap is separable', () => {
    // Slightly below baseline but overlapping → not condemned
    const close: CampaignPerf = { campaign: 'close', cost: 100, clicks: 100, impressions: 1000, sessions: 100, convertingSessions: 19, keyEvents: 19 };
    expect(judgeCampaign(close, baseline).verdict).toBe('working');
    // Far below on a large sample → separable
    const bad: CampaignPerf = { campaign: 'bad', cost: 100, clicks: 500, impressions: 9000, sessions: 500, convertingSessions: 5, keyEvents: 5 };
    expect(judgeCampaign(bad, baseline).verdict).toBe('underperforming');
  });
});

describe('channels', () => {
  const rows = [
    { channel: 'Direct', sessions: 3593, rate: 0.119 },
    { channel: 'Paid Social', sessions: 1857, rate: 0.008 },
    { channel: 'Organic Search', sessions: 1052, rate: 0.218 },
    { channel: 'Organic Social', sessions: 909, rate: 0.223 },
    { channel: 'Cross-network', sessions: 673, rate: 0.004 },
    { channel: 'Paid Search', sessions: 663, rate: 0.089 },
    { channel: 'Display', sessions: 132, rate: 0 },
  ];

  it('marks paid channels, including cross-network and display', () => {
    const ch = buildChannelRates(rows);
    const paid = ch.filter((c) => c.isPaid).map((c) => c.channel).sort();
    expect(paid).toEqual(['Cross-network', 'Display', 'Paid Search', 'Paid Social']);
  });

  it('sorts by conversion rate so the best channel reads first', () => {
    const ch = buildChannelRates(rows);
    expect(ch[0].channel).toBe('Organic Social');
  });

  it('builds a baseline from non-paid, non-direct channels only', () => {
    const base = organicBaseline(buildChannelRates(rows));
    expect(base.n).toBe(1052 + 909);
    expect(base.rate).toBeGreaterThan(0.2);
    expect(base.rate).toBeLessThan(0.23);
  });
});

describe('growthDuringSpend', () => {
  const months: GrowthMonth[] = [
    { month: '2026-02', newUsers: 359, sessions: 351, keyEvents: 0, campaigns: [], spend: 0, measurable: false },
    { month: '2026-03', newUsers: 240, sessions: 291, keyEvents: 0, campaigns: [], spend: 0, measurable: false },
    { month: '2026-04', newUsers: 1436, sessions: 1577, keyEvents: 72, campaigns: ['Campaign #1'], spend: 500, measurable: true },
    { month: '2026-05', newUsers: 1137, sessions: 1408, keyEvents: 504, campaigns: ['Low Income'], spend: 585, measurable: true },
    { month: '2026-08', newUsers: 687, sessions: 818, keyEvents: 239, campaigns: [], spend: 0, measurable: true },
  ];

  it('compares months with spend against months without', () => {
    const g = growthDuringSpend(months);
    expect(g.withSpend.months).toBe(2);
    expect(g.withoutSpend.months).toBe(3);
    expect(g.withSpend.totalSpend).toBe(1085);
    expect(g.multiple).toBeGreaterThan(1);
  });

  it('names the months whose conversion figures cannot be read', () => {
    expect(growthDuringSpend(months).unmeasurable).toEqual(['2026-02', '2026-03']);
  });

  it('handles a history with no spend at all', () => {
    const g = growthDuringSpend(months.filter((m) => m.spend === 0));
    expect(g.withSpend.months).toBe(0);
    expect(g.multiple).toBeNull();
  });
});

describe('qualityByMonth', () => {
  it('excludes months without tracking and caps the rate at one per session', () => {
    const q = qualityByMonth([
      { month: '2026-03', newUsers: 240, sessions: 291, keyEvents: 0, campaigns: [], spend: 0, measurable: false },
      { month: '2026-05', newUsers: 1137, sessions: 100, keyEvents: 504, campaigns: [], spend: 0, measurable: true },
    ]);
    expect(q.map((x) => x.month)).toEqual(['2026-05']);
    expect(q[0].rate.rate).toBe(1); // 504 events over 100 sessions cannot exceed 100%
  });
});

describe('parseMetaCsv', () => {
  const csv = `Campaign name,Amount spent (USD),Impressions,Link clicks,Results
"Retargeting, broad",1234.56,98765,432,21
Prospecting US,"2,000.00",50000,300,10
Total,3234.56,148765,732,31`;

  it('reads the columns Ads Manager exports, including quoted commas', () => {
    const rows = parseMetaCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ campaign: 'Retargeting, broad', spend: 1234.56, impressions: 98765, clicks: 432, results: 21 });
    expect(rows[1].spend).toBe(2000);
  });

  it('drops the Total row so it is not counted as a campaign', () => {
    expect(parseMetaCsv(csv).some((r) => /total/i.test(r.campaign))).toBe(false);
  });

  it('survives a file with no recognisable campaign column', () => {
    expect(parseMetaCsv('foo,bar\n1,2')).toEqual([]);
    expect(parseMetaCsv('')).toEqual([]);
  });
});

describe('metaCoverageGap', () => {
  // An export that only covers Jul 25 - Aug 23 (two boosted posts, $0 spent) while GA4 recorded
  // paid-social sessions in earlier months too.
  const metaExport = `"Reporting starts","Reporting ends","Campaign name","Amount spent (USD)",Impressions,"Link clicks",Results
2026-07-25,2026-08-23,"Post: ""POV: your first pull""",0,0,,
2026-07-25,2026-08-23,"Instagram post: dialing in explained",0,0,,`;

  it('reads the reporting window off the export', async () => {
    const { parseMetaExport } = await import('../paid-lib.js');
    const exp = parseMetaExport(metaExport);
    expect(exp.from).toBe('2026-07-25');
    expect(exp.to).toBe('2026-08-23');
    expect(exp.totalSpend).toBe(0);
    expect(exp.rows).toHaveLength(2);
  });

  it('flags months where paid social ran but the export does not reach', async () => {
    const { parseMetaExport, metaCoverageGap } = await import('../paid-lib.js');
    const gap = metaCoverageGap(parseMetaExport(metaExport), [
      { month: '2026-04', sessions: 208 },
      { month: '2026-05', sessions: 246 },
      { month: '2026-06', sessions: 1247 },
      { month: '2026-07', sessions: 858 },
      { month: '2026-08', sessions: 14 },
    ]);
    // The three months carrying almost all the traffic are outside the window.
    expect(gap.missing.map((m) => m.month)).toEqual(['2026-04', '2026-05', '2026-06']);
    expect(gap.missing.reduce((t, m) => t + m.sessions, 0)).toBe(1701);
    expect(gap.covered).toBe(2); // July and August both fall inside Jul 25 - Aug 23
  });

  it('ignores months with negligible traffic', async () => {
    const { parseMetaExport, metaCoverageGap } = await import('../paid-lib.js');
    const gap = metaCoverageGap(parseMetaExport(metaExport), [{ month: '2026-01', sessions: 2 }]);
    expect(gap.missing).toHaveLength(0);
  });

  it('treats an export with no window as covering nothing', async () => {
    const { parseMetaExport, metaCoverageGap } = await import('../paid-lib.js');
    const noWindow = parseMetaExport('Campaign name,Amount spent\nFoo,100');
    const gap = metaCoverageGap(noWindow, [{ month: '2026-06', sessions: 1247 }]);
    expect(gap.missing).toHaveLength(1);
  });
});

describe('Meta column matching', () => {
  // The real export header. "Cost per results" appears BEFORE "Amount spent
  // (USD)" and contains the word "cost" — matching on header order reported
  // $926.12 of spend as $1.61.
  const header = `"Reporting starts","Reporting ends","Campaign name","Campaign delivery","Attribution setting",Results,"Result indicator",Reach,Frequency,"Cost per results","Ad set budget","Ad set budget type","Amount spent (USD)",Ends,Impressions,"CPM (cost per 1,000 impressions) (USD)","Link clicks",shop_clicks,"CPC (cost per link click) (USD)","CTR (link click-through rate)","Clicks (all)","CTR (all)","CPC (all) (USD)","Landing page views","Cost per landing page view (USD)","Results (initial)","Results (initial) indicator"`;
  const csv = `${header}
2025-03-01,2026-08-23,"Post: ""POV""",not_delivering,"7-day click or 1-day view",3245,actions:link_click,87449,1.217247,0.22725116,26,Daily,737.43,Ongoing,106447,6.927673,3245,,0.227251,3.048465,3207,3.012767,0.229944,1933,0.381495,,
2025-03-01,2026-08-23,"Instagram post",not_delivering,"7-day click or 1-day view",104,profile_visit_view,2062,1.552861,1.11471154,5,Daily,115.93,Ongoing,3202,36.205497,110,,1.053909,3.435353,104,3.24797,1.114712,1,115.93,,`;

  it('takes Amount spent, not Cost per results', async () => {
    const { parseMetaExport } = await import('../paid-lib.js');
    const exp = parseMetaExport(csv);
    expect(exp.totalSpend).toBeCloseTo(853.36, 2); // 737.43 + 115.93, not 1.34
    expect(exp.rows[0].spend).toBe(737.43);
  });

  it('takes Link clicks, not CTR or Clicks (all)', async () => {
    const { parseMetaExport } = await import('../paid-lib.js');
    const rows = parseMetaExport(csv).rows;
    expect(rows[0].clicks).toBe(3245);
    expect(rows[0].impressions).toBe(106447);
    expect(rows[0].landingPageViews).toBe(1933);
  });

  it('records what "Results" actually counts', async () => {
    const { parseMetaExport, isConversionResult } = await import('../paid-lib.js');
    const rows = parseMetaExport(csv).rows;
    expect(rows[0].resultType).toBe('actions:link_click');
    expect(isConversionResult(rows[0].resultType)).toBe(false);
    expect(isConversionResult(rows[1].resultType)).toBe(false);
    expect(isConversionResult('actions:mobile_app_install')).toBe(true);
  });

  it('throws rather than report a sub-cent CPC from the wrong column', async () => {
    const { parseMetaExport } = await import('../paid-lib.js');
    const wrong = `Campaign name,"Cost per results","Link clicks"\nFoo,0.22,3245`;
    expect(() => parseMetaExport(wrong)).toThrow(/spend column looks wrong/);
  });
});
