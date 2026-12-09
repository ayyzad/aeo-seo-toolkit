/** Campaign return math for Singular combined reports. No inferred attribution. */
import type { SingularRow } from '../shared/lib/singular.js';

export interface BackendCampaign {
  source: string;
  campaignId: string;
  users: number;
  cleanUsers: number;
  missingInstallAt: number;
}

export interface PlatformCampaign {
  source: string;
  campaignId: string;
  cost: number;
}

export interface CampaignReturn {
  source: string;
  campaignId: string;
  name: string;
  cost: number | null;
  clicks: number | null;
  installs: number | null;
  revenue7d: number | null;
  backendUsers: number | null;
  cleanUsers: number | null;
  missingInstallAt: number | null;
  platformCost: number | null;
  costDeltaPct: number | null;
  cpi: number | null;
  cleanCac: number | null;
  roas7d: number | null;
  checks: string[];
}

function value(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function sourceKey(source: string): string {
  const s = source.toLowerCase().replace(/\s*\(custom\)$/, '').trim();
  if (/^(facebook|facebook ads|meta|meta ads)$/.test(s)) return 'meta';
  if (/^(google|google ads|adwords)$/.test(s)) return 'google';
  if (/^(tiktok|tiktok ads)$/.test(s)) return 'tiktok';
  return s;
}

function key(source: string, id: string): string { return `${sourceKey(source)}\u0000${id}`; }
function usableId(id: string): boolean { return Boolean(id && !/^(unattributed|unknown|\(none\)|\(not set\))$/i.test(id)); }

/** Strict, aggregate-only CSV: source,campaign_id,users,clean_users,missing_install_at. */
export function parseBackendCsv(text: string): BackendCampaign[] {
  const lines = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  if (lines.shift()?.trim() !== 'source,campaign_id,users,clean_users,missing_install_at') {
    throw new Error('Backend CSV must have source,campaign_id,users,clean_users,missing_install_at header');
  }
  return lines.filter(Boolean).map((line, i) => {
    const cells = line.split(',');
    if (cells.length !== 5) throw new Error(`Backend CSV row ${i + 2}: expected five simple columns`);
    const [source, campaignId, rawUsers, rawClean, rawMissing] = cells;
    const users = value(rawUsers), cleanUsers = value(rawClean), missingInstallAt = value(rawMissing);
    if (!source || !usableId(campaignId) || users === null || cleanUsers === null || missingInstallAt === null ||
        ![users, cleanUsers, missingInstallAt].every(Number.isInteger) || cleanUsers < 0 || users < cleanUsers || missingInstallAt < 0 || missingInstallAt > users) {
      throw new Error(`Backend CSV row ${i + 2}: invalid source, campaign ID, or counts`);
    }
    return { source, campaignId, users, cleanUsers, missingInstallAt };
  });
}

/** Strict reconciliation CSV from ads platforms: source,campaign_id,cost. */
export function parsePlatformCsv(text: string): PlatformCampaign[] {
  const lines = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  if (lines.shift()?.trim() !== 'source,campaign_id,cost') throw new Error('Platform CSV must have source,campaign_id,cost header');
  return lines.filter(Boolean).map((line, i) => {
    const cells = line.split(',');
    if (cells.length !== 3) throw new Error(`Platform CSV row ${i + 2}: expected three simple columns`);
    const [source, campaignId, rawCost] = cells;
    const cost = value(rawCost);
    if (!source || !usableId(campaignId) || cost === null || cost < 0) throw new Error(`Platform CSV row ${i + 2}: invalid source, campaign ID, or cost`);
    return { source, campaignId, cost };
  });
}

export function campaignReturns(
  rows: SingularRow[],
  backend: BackendCampaign[] | null,
  platform: PlatformCampaign[] | null,
  revenueMature: boolean,
): { campaigns: CampaignReturn[]; unmatchedBackend: BackendCampaign[]; unmatchedPlatform: PlatformCampaign[] } {
  const backendByKey = new Map<string, BackendCampaign>();
  for (const b of backend ?? []) {
    const k = key(b.source, b.campaignId);
    if (backendByKey.has(k)) throw new Error(`Duplicate backend campaign ${b.source}/${b.campaignId}`);
    backendByKey.set(k, b);
  }
  const platformByKey = new Map<string, PlatformCampaign>();
  for (const p of platform ?? []) {
    const k = key(p.source, p.campaignId);
    if (platformByKey.has(k)) throw new Error(`Duplicate platform campaign ${p.source}/${p.campaignId}`);
    platformByKey.set(k, p);
  }

  // Singular can split one ID across changing campaign names. Aggregate before
  // joining backend users, or a single cohort would be counted more than once.
  const groups = new Map<string, { source: string; campaignId: string; names: Set<string>; cost: number | null; clicks: number | null; installs: number | null; revenue: number | null }>();
  const add = (oldValue: number | null, next: number | null) => next === null ? oldValue : (oldValue ?? 0) + next;
  for (const row of rows) {
    const source = String(row.source ?? 'unknown');
    const campaignId = String(row.unified_campaign_id ?? '');
    const groupKey = key(source, usableId(campaignId) ? campaignId : `missing:${String(row.unified_campaign_name ?? '')}`);
    const group = groups.get(groupKey) ?? { source, campaignId, names: new Set<string>(), cost: null, clicks: null, installs: null, revenue: null };
    group.names.add(String(row.unified_campaign_name ?? 'unknown'));
    group.cost = add(group.cost, value(row.adn_cost));
    group.clicks = add(group.clicks, value(row.custom_clicks));
    group.installs = add(group.installs, value(row.custom_installs));
    group.revenue = add(group.revenue, row.revenue && typeof row.revenue === 'object' ? value((row.revenue as Record<string, unknown>)['7d']) : null);
    groups.set(groupKey, group);
  }

  const matchedBackend = new Set<string>(), matchedPlatform = new Set<string>();
  const campaigns = [...groups.values()].map((group) => {
    const { source, campaignId, cost, clicks, installs } = group;
    const name = group.names.size === 1 ? [...group.names][0] : `Multiple names (${group.names.size})`;
    const revenue7d = revenueMature ? group.revenue : null;
    const k = key(source, campaignId);
    const b = usableId(campaignId) ? backendByKey.get(k) : undefined;
    const p = usableId(campaignId) ? platformByKey.get(k) : undefined;
    if (b) matchedBackend.add(k);
    if (p) matchedPlatform.add(k);
    const costDeltaPct = cost !== null && p && p.cost > 0 ? 100 * (cost - p.cost) / p.cost : null;
    const checks: string[] = [];
    if (cost !== null && cost > 0 && !usableId(campaignId)) checks.push('missing campaign ID');
    if (cost !== null && cost > 0 && !b && backend !== null) checks.push('no backend match');
    if (cost !== null && cost > 0 && !p && platform !== null) checks.push('no platform spend match');
    if (costDeltaPct !== null && Math.abs(costDeltaPct) > 5) checks.push('spend differs >5%');
    if (b && b.missingInstallAt > 0) checks.push('backend cohort has signup-date fallbacks');
    return {
      source, campaignId, name, cost, clicks, installs, revenue7d,
      backendUsers: b?.users ?? null, cleanUsers: b?.cleanUsers ?? null,
      missingInstallAt: b?.missingInstallAt ?? null, platformCost: p?.cost ?? null,
      costDeltaPct,
      cpi: cost !== null && cost > 0 && installs !== null && installs > 0 ? cost / installs : null,
      cleanCac: cost !== null && cost > 0 && b && b.cleanUsers > 0 ? cost / b.cleanUsers : null,
      roas7d: cost !== null && cost > 0 && revenue7d !== null ? revenue7d / cost : null,
      checks,
    };
  });
  return {
    campaigns: campaigns.sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0) || a.source.localeCompare(b.source)),
    unmatchedBackend: (backend ?? []).filter((b) => !matchedBackend.has(key(b.source, b.campaignId))),
    unmatchedPlatform: (platform ?? []).filter((p) => !matchedPlatform.has(key(p.source, p.campaignId))),
  };
}
