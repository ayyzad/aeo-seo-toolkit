import { describe, expect, it } from 'vitest';
import { campaignReturns, parseBackendCsv, parsePlatformCsv } from '../singular-paid-report.js';

describe('Singular paid campaign return', () => {
  const rows = [{
    source: 'Google Ads', unified_campaign_id: '123', unified_campaign_name: 'Launch',
    adn_cost: 100, custom_clicks: 30, custom_installs: 5, revenue: { '7d': 40 },
  }];

  it('joins exact campaign IDs across source aliases and computes only supported ratios', () => {
    const backend = parseBackendCsv('source,campaign_id,users,clean_users,missing_install_at\ngoogle,123,4,2,1\n');
    const platform = parsePlatformCsv('source,campaign_id,cost\ngoogle,123,102\n');
    const result = campaignReturns(rows, backend, platform, true);
    expect(result.campaigns[0]).toMatchObject({ cpi: 20, cleanCac: 50, roas7d: 0.4, cleanUsers: 2, platformCost: 102 });
    expect(result.campaigns[0].checks).toEqual(['backend cohort has signup-date fallbacks']);
  });

  it('does not calculate revenue on an immature cohort or clean CAC without backend data', () => {
    const result = campaignReturns(rows, null, null, false);
    expect(result.campaigns[0]).toMatchObject({ cpi: 20, cleanCac: null, roas7d: null, revenue7d: null });
  });

  it('aggregates renamed rows for one campaign before joining its backend cohort', () => {
    const backend = [{ source: 'google', campaignId: '123', users: 4, cleanUsers: 2, missingInstallAt: 0 }];
    const result = campaignReturns([rows[0], { ...rows[0], unified_campaign_name: 'New name', adn_cost: 50, custom_installs: 2 }], backend, null, true);
    expect(result.campaigns).toHaveLength(1);
    expect(result.campaigns[0]).toMatchObject({ name: 'Multiple names (2)', cost: 150, installs: 7, cleanUsers: 2, cleanCac: 75 });
  });

  it('flags a missing campaign key and mismatched platform cost', () => {
    const result = campaignReturns([
      { ...rows[0], unified_campaign_id: 'Unattributed' }, rows[0],
    ], [], [{ source: 'Google Ads', campaignId: '123', cost: 80 }], true);
    expect(result.campaigns[0].checks).toContain('missing campaign ID');
    expect(result.campaigns[1].checks).toContain('spend differs >5%');
    expect(result.campaigns[1].cleanCac).toBeNull();
  });

  it('rejects malformed or impossible backend counts', () => {
    expect(() => parseBackendCsv('source,campaign_id,users,clean_users,missing_install_at\ngoogle,123,2,3,0\n')).toThrow('invalid');
    expect(() => campaignReturns(rows, [
      { source: 'google', campaignId: '123', users: 2, cleanUsers: 1, missingInstallAt: 0 },
      { source: 'Google Ads', campaignId: '123', users: 2, cleanUsers: 1, missingInstallAt: 0 },
    ], null, false)).toThrow('Duplicate backend');
  });
});
