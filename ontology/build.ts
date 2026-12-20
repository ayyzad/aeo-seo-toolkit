import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getSite, getSiteDir } from '../shared/sites/registry.js';
import type { SeoSnapshot } from '../shared/seo/types.js';
import type { RedditSnapshot } from '../shared/reddit/types.js';
import type { CompetitorContentSnapshot } from '../shared/competitor-content/types.js';
import type { KeywordIntelSnapshot } from '../shared/keyword-intel/types.js';
import type { AdsIntelSnapshot } from '../shared/ads-intel/types.js';
import type { SocialSnapshot } from '../shared/social/types.js';
import type { LocalSnapshot } from '../shared/local/types.js';
import type { StoreSnapshot } from '../shared/store/types.js';
import { GraphBuilder } from './graph.js';
import { loadOntologyMaps, seedMapObjects } from './maps.js';
import { listLoadedSeeds, loadSeedJson } from './load-seeds.js';
import { checkInvariants } from './invariants.js';
import { boostByPageValue, synthesizeDecisions } from '../decisions/rules/seo.js';
import { synthesizeLocalDecisions } from '../decisions/rules/local.js';
import { synthesizeStoreDecisions } from '../decisions/rules/store.js';
import { foldKeywordGaps, mergeSameWork, synthesizeAeoDecisions, type AeoSeed } from '../decisions/rules/aeo.js';
import { checkAgainstLedger, type LedgerData } from '../decisions/ledger-check.js';
import { loadCanonical } from './canonical.js';
import { ingestSeoSnapshot } from './ingest/seo.js';
import { ingestRedditSnapshot } from './ingest/reddit.js';
import { ingestCompetitorContentSnapshot } from './ingest/competitor.js';
import { ingestKeywordIntelSnapshot } from './ingest/keywords.js';
import { ingestSingularSnapshot, type SingularSeed } from './ingest/singular.js';
import { ingestAppStoreSnapshot, type AppStoreSeedShape } from './ingest/app-store.js';
import { ingestAdsSnapshot } from './ingest/ads.js';
import { ingestSocialSnapshot } from './ingest/social.js';
import { ingestLocalSnapshot } from './ingest/local.js';
import { ingestStoreSnapshot } from './ingest/store.js';
import { DRIVER_LABEL, driverOf, type IntelligenceReport, type OntGraph } from './types.js';

export interface BuildIntelligenceOptions {
  siteId: string;
  /** The action ledger and its learnings, loaded from the database (decisions/ledger/store.mjs). */
  ledger: LedgerData;
  /** When true, still build from maps if no seeds */
  allowEmptySeeds?: boolean;
}

export interface BuildIntelligenceResult {
  graph: OntGraph;
  report: IntelligenceReport;
  derivedDir: string;
}

export function derivedDir(siteId: string): string {
  return resolve(getSiteDir(siteId), 'ontology', 'derived');
}

/**
 * Curated maps + seed snapshots → graph → invariants → decisions.
 */
export function buildIntelligence(opts: BuildIntelligenceOptions): BuildIntelligenceResult {
  const { siteId } = opts;
  const maps = loadOntologyMaps(siteId);
  const seedsLoaded = listLoadedSeeds(siteId);

  const seo = loadSeedJson<SeoSnapshot>(siteId, 'seo');
  const windowId = seo?.meta.window.id ?? null;

  const g = new GraphBuilder(siteId, windowId);
  seedMapObjects(g, maps, siteId);

  if (seo) ingestSeoSnapshot(g, siteId, seo, maps);

  const reddit = loadSeedJson<RedditSnapshot>(siteId, 'reddit');
  if (reddit) ingestRedditSnapshot(g, siteId, reddit, maps);

  const competitor = loadSeedJson<CompetitorContentSnapshot>(siteId, 'competitor-content');
  if (competitor) ingestCompetitorContentSnapshot(g, siteId, competitor, maps);

  const keywords = loadSeedJson<KeywordIntelSnapshot>(siteId, 'keyword-intel');
  if (keywords) ingestKeywordIntelSnapshot(g, siteId, keywords, maps);

  // OPTIONAL connectors: only present when someone ran `npm run singular` / `npm run app-store`. They write
  // the same vendor-neutral conversion metrics GA4 does, so the rules do not care who supplied them.
  const singular = loadSeedJson<SingularSeed>(siteId, 'singular');
  if (singular) ingestSingularSnapshot(g, siteId, singular);

  const appStore = loadSeedJson<AppStoreSeedShape>(siteId, 'app-store');
  if (appStore) ingestAppStoreSnapshot(g, siteId, appStore);

  // Optional sources: competitor ads and competitor organic social (both scraped through Apify).
  const ads = loadSeedJson<AdsIntelSnapshot>(siteId, 'ads-intel');
  if (ads) ingestAdsSnapshot(g, siteId, ads, maps);

  const social = loadSeedJson<SocialSnapshot>(siteId, 'social');
  if (social) ingestSocialSnapshot(g, siteId, social, maps);

  // Business-type sources (SiteConfig.siteType): a local business's NAP and map results, a store's product data
  // and shopping results. Present only when `npm run local-presence` / `store-presence` has run for the site.
  const local = loadSeedJson<LocalSnapshot>(siteId, 'local');
  if (local) ingestLocalSnapshot(g, siteId, local, maps);

  const store = loadSeedJson<StoreSnapshot>(siteId, 'store');
  if (store) ingestStoreSnapshot(g, siteId, store, maps);

  // Pre-check before opportunities (opportunities add objects)
  let inv = checkInvariants(g.build());
  if (inv.errors.length) {
    // still synthesize if only soft issues — hard errors throw
    const hard = inv.errors.filter((e) => !e.includes('Empty graph'));
    if (hard.length) {
      // Write the (empty) derived files too — otherwise intel-act keeps reading
      // the previous run's decisions as if they were fresh.
      const report = emptyReport(siteId, windowId, g, inv, seedsLoaded);
      const graph = g.build();
      const dir = derivedDir(siteId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'graph.json'), JSON.stringify(graph, null, 2) + '\n');
      writeFileSync(join(dir, 'decisions.json'), JSON.stringify(report, null, 2) + '\n');
      writeFileSync(join(dir, 'decisions.md'), renderDecisionsMarkdown(report));
      return { graph, report, derivedDir: dir };
    }
  }

  const seoDecisions = [
    ...synthesizeDecisions(g, siteId, windowId),
    ...(local ? synthesizeLocalDecisions(g, local.meta.window.id) : []),
    ...(store ? synthesizeStoreDecisions(g, store.meta.window.id) : []),
  ];

  // AEO: what AI answers show, as decisions in the ledger's vocabulary.
  const canonical = loadCanonical(siteId);
  const aeo = loadSeedJson<AeoSeed>(siteId, 'aeo');
  const ownName = maps.brands.find((b) => b.role === 'own')?.name ?? siteId;
  // Work on a page that earns visits and converts ranks above the same work on a page that does not.
  const aeoDecisions = aeo
    ? boostByPageValue(synthesizeAeoDecisions(aeo, canonical, ownName, { neverName: getSite(siteId).neverName }), g, siteId, getSite(siteId).domain)
    : [];

  // Re-check after opportunities
  const graph = g.build();

  // Nothing we already track, are waiting on, or tried without success.
  const host = `https://${getSite(siteId).domain}`;
  // A keyword gap whose intent group already has a new page decided, or a cited page of ours, joins that work.
  const seoFolded = foldKeywordGaps(seoDecisions, aeoDecisions, aeo, canonical);
  const { kept, suppressed } = checkAgainstLedger(siteId, [...seoFolded, ...aeoDecisions], graph, canonical, host, opts.ledger);
  // SEO and AEO can land on the same work (a conversion gap and a rival-first page): one decision.
  const decisions = mergeSameWork(kept).sort((a, b) => b.score - a.score);
  // Every action says what drove it: AI answers, search and site data, or both.
  for (const d of [...decisions, ...suppressed.map((x) => x.decision)]) d.driver = driverOf(d.sources);
  inv = checkInvariants(graph);

  // Opportunity supports: ensure every Opportunity has ≥1 supports or evidence in decision
  for (const d of decisions) {
    const supports = graph.links.filter((l) => l.type === 'supports' && l.to === d.id);
    if (supports.length === 0 && d.evidence.length === 0) {
      inv.warnings.push(`Opportunity ${d.id} has no supports links (evidence on decision only)`);
    }
  }

  const byType: Record<string, number> = {};
  for (const o of graph.objects) {
    byType[o.type] = (byType[o.type] ?? 0) + 1;
  }

  const report: IntelligenceReport = {
    siteId,
    generatedAt: new Date().toISOString(),
    windowId,
    schemaVersion: 1,
    graphStats: {
      objects: graph.objects.length,
      links: graph.links.length,
      byType,
    },
    decisions,
    invariantErrors: inv.errors,
    invariantWarnings: inv.warnings,
    seedsLoaded,
    suppressed,
  };

  const dir = derivedDir(siteId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'graph.json'), JSON.stringify(graph, null, 2) + '\n');
  writeFileSync(join(dir, 'decisions.json'), JSON.stringify(report, null, 2) + '\n');
  writeFileSync(join(dir, 'decisions.md'), renderDecisionsMarkdown(report));

  return { graph, report, derivedDir: dir };
}

function emptyReport(
  siteId: string,
  windowId: string | null,
  g: GraphBuilder,
  inv: { errors: string[]; warnings: string[] },
  seedsLoaded: string[],
): IntelligenceReport {
  const graph = g.build();
  const byType: Record<string, number> = {};
  for (const o of graph.objects) byType[o.type] = (byType[o.type] ?? 0) + 1;
  return {
    siteId,
    generatedAt: new Date().toISOString(),
    windowId,
    schemaVersion: 1,
    graphStats: { objects: graph.objects.length, links: graph.links.length, byType },
    decisions: [],
    invariantErrors: inv.errors,
    invariantWarnings: inv.warnings,
    seedsLoaded,
  };
}

function renderDecisionsMarkdown(report: IntelligenceReport): string {
  const lines: string[] = [
    `# Intelligence decisions — ${report.siteId}`,
    '',
    `Generated: ${report.generatedAt}`,
    `Window: ${report.windowId ?? 'n/a'}`,
    `Seeds: ${report.seedsLoaded.join(', ') || 'none'}`,
    `Graph: ${report.graphStats.objects} objects, ${report.graphStats.links} links`,
    '',
  ];

  if (report.invariantErrors.length) {
    lines.push('## Invariant errors', '');
    for (const e of report.invariantErrors) lines.push(`- ❌ ${e}`);
    lines.push('');
  }

  lines.push('## Ranked decisions', '');
  const top = report.decisions.filter((d) => d.type !== 'thin').slice(0, 25);
  if (!top.length) {
    lines.push(
      '_No decisions: run health / reddit / competitor-content / ads-intel / social / keyword-intel to produce seeds._',
      '',
    );
  }
  for (const [i, d] of top.entries()) {
    lines.push(`### ${i + 1}. [${d.type}] ${d.title}`);
    lines.push('');
    lines.push(`- **Score:** ${d.score}`);
    lines.push(`- **Action:** \`${d.action}\``);
    lines.push(`- **Subject:** \`${d.subjectId}\``);
    lines.push(`- **Driven by:** ${DRIVER_LABEL[d.driver ?? driverOf(d.sources)]} (${d.sources.join(', ')})`);
    if (d.kind) lines.push(`- **Work:** ${d.kind}/${d.tactic}${d.target ? ` on ${d.target}` : ''} (subject \`${d.subject ?? '?'}\`)`);
    if (d.trackRecord) lines.push(`- **Track record:** ${d.tactic} worked ${d.trackRecord.worked} of ${d.trackRecord.measured}; score ×${d.trackRecord.factor}`);
    if (d.ledger) lines.push(`- **Ledger:** ${d.ledger.note} (${d.ledger.actionId}, ${d.ledger.status})`);
    if (d.themes.length) lines.push(`- **Themes:** ${d.themes.join(', ')}`);
    lines.push(`- **Reasons:**`);
    for (const r of d.reasons) lines.push(`  - ${r}`);
    lines.push(`- **Evidence:**`);
    for (const e of d.evidence) lines.push(`  - *(${e.source})* ${e.summary}`);
    lines.push('');
  }
  if (report.suppressed?.length) {
    lines.push(`## Held back by the ledger or a site rule (${report.suppressed.length})`, '');
    for (const x of report.suppressed) lines.push(`- [${x.decision.type}, ${DRIVER_LABEL[x.decision.driver ?? driverOf(x.decision.sources)]}] ${x.decision.title}: ${x.reason}`);
    lines.push('');
  }
  return lines.join('\n');
}
