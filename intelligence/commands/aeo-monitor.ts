#!/usr/bin/env tsx
/**
 * AEO Monitor: Track brand visibility across AI answer engines.
 *
 * Fixed taxonomized prompt panel → multi-engine scan → segmented rates + gap classes.
 * See sites/<site>/research/aeo-prompt-playbook.md
 *
 * Usage:
 *   npm run aeo-monitor                                        # all sites
 *   npm run aeo-monitor -- --site example-site                 # single site
 *   npm run aeo-monitor -- --cluster espresso-machines-guides
 *   npm run aeo-monitor -- --no-claude                         # skip the Claude engine
 */

import chalk from 'chalk';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { getSite, getSiteDir, listSites } from '../../shared/sites/registry.js';
import { askClaude, HAIKU_MODEL } from '../../shared/lib/anthropic.js';
import { describeClaudeRoute } from '../../shared/lib/claude-client.js';
import { scrapePage } from '../../shared/lib/scraper.js';
import { getCachedScrape, setCachedScrape } from '../../shared/db.js';
import {
  isOpenAIConfigured,
  isClaudeSearchConfigured,
  isDataForSeoConfigured,
  queryProvider,
  queryAiOverview,
  scoreCitationGap,
  type LlmResult,
  type ProviderOutcome,
} from '../aeo/shared.js';
import { buildBrandMatcher, loadBrandSpecs } from '../aeo/brands.js';
import { classifyRecommendations } from '../aeo/recommend-classify.js';
import {
  loadBenchmarks,
  loadRawPanel,
  filterBenchmarksByCluster,
  type BenchmarkEntry,
} from '../aeo/benchmarks.js';
import { analyzeGaps, writeGapFile } from '../aeo/gaps.js';
import {
  citesOwnDomain,
  scoreBrandAccuracy,
  classifyGap,
  accuracyIsGood,
} from '../aeo/accuracy.js';
import type { AccuracyScore } from '../aeo/types.js';
import {
  buildSnapshot,
  appendToHistory,
  getComparableSnapshot,
  getLastSnapshot,
  generateMarkdownReport,
  writeReport,
  writeScanArchive,
  type EngineStatus,
  type ScanResult,
  type ProviderResult,
} from '../aeo/report.js';

// ── CLI Args ───────────────────────────────────────────────────────────

const { values: args } = parseArgs({
  options: {
    site: { type: 'string' },
    cluster: { type: 'string' },
    'no-claude': { type: 'boolean' },
  },
  strict: false,
});

// ── Sentiment Analysis ─────────────────────────────────────────────────

async function analyzeSentiment(
  question: string,
  responses: string[],
  brandName: string,
): Promise<'positive' | 'negative' | 'neutral'> {
  const combined = responses.join('\n\n---\n\n');
  const result = await askClaude(
    'You are a sentiment classifier. Respond with exactly one word: positive, negative, or neutral.',
    `Classify the overall sentiment toward "${brandName}" in the following AI-generated responses to the question: "${question}"\n\n${combined.slice(0, 3000)}`,
    { maxTokens: 10, temperature: 0, model: HAIKU_MODEL },
  );

  const m = /^(?:\W*)(positive|negative|neutral)/i.exec(result);
  if (m) return m[1].toLowerCase() as 'positive' | 'negative' | 'neutral';
  console.log(chalk.dim(`    Sentiment classifier returned "${result.trim().slice(0, 40)}" — recorded as neutral`));
  return 'neutral';
}

// ── Site Scanner ───────────────────────────────────────────────────────

async function scanSite(siteId: string, clusterFilter?: string): Promise<void> {
  const site = getSite(siteId);
  if (!site.aeoEnabled) {
    console.log(chalk.yellow(`AEO is paused for ${site.displayName}. Organic/blog commands still run (\`health\`, \`keyword-intel\`, \`produce --skip-refill\`).`));
    return;
  }
  const clusterLabel = clusterFilter ? ` (cluster: ${clusterFilter})` : '';
  console.log(chalk.bold(`\nAEO Monitor — ${site.displayName}${clusterLabel}\n`));

  // Load knowledge base for competitor list
  const kbPath = resolve(getSiteDir(siteId), 'knowledge-base.json');
  if (!existsSync(kbPath)) {
    console.log(chalk.red('  No knowledge-base.json found, skipping'));
    return;
  }
  const kb = JSON.parse(readFileSync(kbPath, 'utf-8'));
  const competitors: string[] = (kb.competitors || []).map((c: any) => c.name || c);
  const brandName: string = kb.product?.name || site.displayName;
  const ownDomains = [site.domain];
  // Optional: a site with a token sets kb.product.tokenSymbol so "<SYMBOL> token" counts as a brand mention.
  const tokenName: string | undefined = kb.product?.tokenSymbol ?? kb.product?.token;
  // Word-boundary matchers with aliases from ontology/maps/brands.json — not substrings.
  const matchers = loadBrandSpecs(siteId, { brandName, ownDomains, competitors, tokenName }).map(buildBrandMatcher);
  const ownSpec = matchers.find((m) => m.spec.role === 'own')?.spec;
  const ownName = ownSpec?.name ?? brandName;
  const legacyDomains = ownSpec?.legacyDomains ?? [];
  const trackedBrands = matchers.map((m) => m.spec.name);

  // Load taxonomized panel (v2) or legacy cluster map
  const { panel } = loadRawPanel(siteId);
  let benchmarks: BenchmarkEntry[] = loadBenchmarks(siteId);
  if (clusterFilter) {
    benchmarks = filterBenchmarksByCluster(benchmarks, clusterFilter);
    if (benchmarks.length === 0) {
      console.log(chalk.yellow(`  No benchmark queries found for cluster "${clusterFilter}".`));
      return;
    }
    console.log(
      chalk.dim(`  Filtered to ${benchmarks.length} prompts for cluster "${clusterFilter}"`),
    );
  }
  if (benchmarks.length === 0) {
    console.log(
      chalk.yellow('  No benchmark queries found. Add aeo-curated-queries.json to the site directory.'),
    );
    return;
  }

  const axisCounts = {
    branded: benchmarks.filter((b) => b.brandAxis === 'branded').length,
    unbranded: benchmarks.filter((b) => b.brandAxis === 'unbranded').length,
    competitorSeeded: benchmarks.filter((b) => b.brandAxis === 'competitor-seeded').length,
  };
  console.log(
    chalk.dim(
      `  Panel axes: branded=${axisCounts.branded} unbranded=${axisCounts.unbranded} competitor-seeded=${axisCounts.competitorSeeded}`,
    ),
  );

  const useOpenAI = isOpenAIConfigured();
  const useAio = isDataForSeoConfigured();
  // The Claude key also pays for the recommendation classifier.
  const anthropicReady = isClaudeSearchConfigured();
  const useClaude = anthropicReady && !args['no-claude'];
  if (!anthropicReady) {
    console.log(chalk.dim('  ANTHROPIC_API_KEY not set and CLAUDE_VIA_AI_GATEWAY off — skipping the Claude engine and the recommended-vs-mentioned classifier'));
  } else if (!useClaude) {
    console.log(chalk.dim('  --no-claude — skipping the Claude engine'));
  } else {
    console.log(chalk.dim(`  Claude with web search (scored separately from ChatGPT|Gemini), via ${describeClaudeRoute()}`));
  }
  if (!useOpenAI) {
    console.log(chalk.dim('  OPENAI_API_KEY not set — scanning with Gemini only'));
  }
  if (!useAio) {
    console.log(chalk.dim('  FIRECRAWL_API_KEY not set — skipping Google AI Overviews'));
  } else {
    console.log(chalk.dim('  Google AI Overviews via Firecrawl, 7 credits each (scored separately from chat engines)'));
  }

  // Scan each benchmark
  const results: ScanResult[] = [];
  const engineErrors = { chatgpt: 0, gemini: 0, claude: 0, aio: 0 };

  for (let i = 0; i < benchmarks.length; i++) {
    const benchmark = benchmarks[i];
    console.log(chalk.dim(`  [${i + 1}/${benchmarks.length}] ${benchmark.question.slice(0, 70)}...`));

    // Query providers in parallel
    const promises: Promise<ProviderOutcome>[] = [queryProvider('gemini', benchmark.question, matchers)];
    if (useOpenAI) {
      promises.push(queryProvider('chatgpt', benchmark.question, matchers));
    }
    if (useAio) {
      promises.push(queryAiOverview(benchmark.question, matchers));
    }
    if (useClaude) {
      promises.push(queryProvider('claude', benchmark.question, matchers));
    }

    const outcomes = await Promise.all(promises);
    const llmResults = outcomes
      .filter((o): o is Extract<ProviderOutcome, { ok: true }> => o.ok)
      .map((o) => o.result)
      .filter((r) => r.provider === 'chatgpt' || r.provider === 'gemini');
    const aioOutcome = outcomes.find((x) => x.provider === 'aio');
    const statusOf = (provider: 'chatgpt' | 'gemini' | 'claude' | 'aio'): EngineStatus => {
      const o = outcomes.find((x) => x.provider === provider);
      if (!o) return 'skipped';
      if (o.ok) return 'ok';
      if (provider === 'aio' && o.error === 'no-overview') return 'absent';
      if (o.error === 'not-configured') return 'skipped';
      return 'failed';
    };
    const engineStatus: Record<'chatgpt' | 'gemini' | 'claude' | 'aio', EngineStatus> = {
      chatgpt: statusOf('chatgpt'),
      gemini: statusOf('gemini'),
      claude: statusOf('claude'),
      aio: statusOf('aio'),
    };
    if (engineStatus.chatgpt === 'failed') engineErrors.chatgpt++;
    if (engineStatus.gemini === 'failed') engineErrors.gemini++;
    if (engineStatus.claude === 'failed') engineErrors.claude++;
    if (engineStatus.aio === 'failed') engineErrors.aio++;

    const chatgptResult = llmResults.find((r) => r.provider === 'chatgpt');
    const geminiResult = llmResults.find((r) => r.provider === 'gemini');
    const aioResult = aioOutcome && aioOutcome.ok ? aioOutcome.result : undefined;
    const claudeOutcome = outcomes.find((x) => x.provider === 'claude');
    const claudeResult = claudeOutcome && claudeOutcome.ok ? claudeOutcome.result : undefined;

    const toProviderResult = (r: LlmResult | undefined): ProviderResult | null => {
      if (!r) return null;
      const citesOwn = citesOwnDomain(r.urlsCited, ownDomains, r.citedDomains);
      const accuracy = scoreBrandAccuracy(r.text, brandName, r.mentionsOwn, {
        mentionIndex: r.ownMentionIndex,
        signals: site.aeoAccuracy,
      });
      return {
        mentionsOwn: r.mentionsOwn,
        competitorsMentioned: r.brandsMentioned,
        sourcesCited: r.urlsCited,
        citedDomains: r.citedDomains,
        attributions: r.attributions,
        responseText: r.text,
        citesOwnDomain: citesOwn,
        accuracy,
        ...(r.confusedWith.length ? { confusedWith: r.confusedWith } : {}),
        ...(legacyDomains.length && citesOwnDomain(r.urlsCited, legacyDomains, r.citedDomains)
          ? { citesLegacyDomain: true }
          : {}),
      };
    };

    // Recommended vs mentioned: one cheap classifier call per answer, in parallel.
    const classify = async (pr: ProviderResult | null): Promise<void> => {
      if (!pr || !anthropicReady) return;
      const recommended = await classifyRecommendations(benchmark.question, pr.responseText, matchers);
      if (recommended) pr.recommended = recommended;
    };
    const recommendedOwnOf = (prs: Array<ProviderResult | null>): boolean | undefined => {
      const classified = prs.filter((p): p is ProviderResult => !!p && p.recommended !== undefined);
      if (classified.length === 0) return undefined;
      return classified.some((p) => p.recommended!.some((n) => n.toLowerCase() === ownName.toLowerCase()));
    };

    if (llmResults.length === 0) {
      // No engine answered: record the attempt, keep it out of every rate.
      console.log(chalk.yellow(`    No engine answered — prompt left unscored`));
      results.push({
        promptId: benchmark.id,
        question: benchmark.question,
        contentType: benchmark.clusterId,
        clusterId: benchmark.clusterId,
        brandAxis: benchmark.brandAxis,
        intent: benchmark.intent,
        journey: benchmark.journey,
        claim: benchmark.claim,
        ...(benchmark.words ? { words: benchmark.words } : {}),
        chatgpt: null,
        gemini: null,
        claude: toProviderResult(claudeResult),
        aiOverview: toProviderResult(aioResult),
        citationGap: 'high',
        sentiment: 'absent',
        mentionsOwn: false,
        citesOwnDomain: false,
        accuracy: 'n/a',
        gapClass: 'list-miss',
        scored: false,
        engineStatus,
      });
      continue;
    }

    const chatgptPr = toProviderResult(chatgptResult);
    const geminiPr = toProviderResult(geminiResult);
    const aioPr = toProviderResult(aioResult);
    const claudePr = toProviderResult(claudeResult);
    await Promise.all([chatgptPr, geminiPr, claudePr, aioPr].map(classify));
    const recommendedOwn = recommendedOwnOf([chatgptPr, geminiPr]);
    const ownMentioned = Boolean(chatgptPr?.mentionsOwn || geminiPr?.mentionsOwn);
    const citesOwn = Boolean(chatgptPr?.citesOwnDomain || geminiPr?.citesOwnDomain);

    // Best accuracy across engines that mentioned us
    const accCandidates = [chatgptPr, geminiPr]
      .filter((p): p is ProviderResult => Boolean(p?.mentionsOwn))
      .map((p) => p.accuracy);
    let accuracy: AccuracyScore = 'n/a';
    if (accCandidates.includes('accurate')) accuracy = 'accurate';
    else if (accCandidates.includes('partial')) accuracy = 'partial';
    else if (accCandidates.includes('inaccurate')) accuracy = 'inaccurate';
    else if (accCandidates.includes('unknown')) accuracy = 'unknown';

    const competitorCount = new Set([
      ...(chatgptPr?.competitorsMentioned ?? []),
      ...(geminiPr?.competitorsMentioned ?? []),
    ]).size;

    const gapClass = classifyGap({
      brandAxis: benchmark.brandAxis,
      mentionsOwn: ownMentioned,
      accuracy,
      citesOwn,
      competitorCount,
    });

    // Sentiment — only if the site's own brand was mentioned
    let sentiment: ScanResult['sentiment'] = 'absent';
    if (ownMentioned) {
      try {
        const responseTexts = llmResults.filter((r) => r.mentionsOwn).map((r) => r.text);
        sentiment = await analyzeSentiment(benchmark.question, responseTexts, brandName);
      } catch (err: any) {
        console.log(chalk.dim(`    Sentiment analysis failed: ${err.message}`));
        sentiment = 'neutral';
      }
    }

    results.push({
      promptId: benchmark.id,
      question: benchmark.question,
      contentType: benchmark.clusterId,
      clusterId: benchmark.clusterId,
      brandAxis: benchmark.brandAxis,
      intent: benchmark.intent,
      journey: benchmark.journey,
      claim: benchmark.claim,
      ...(benchmark.words ? { words: benchmark.words } : {}),
      chatgpt: chatgptPr,
      gemini: geminiPr,
      claude: claudePr,
      aiOverview: aioPr,
      citationGap: scoreCitationGap(llmResults),
      sentiment,
      mentionsOwn: ownMentioned,
      citesOwnDomain: citesOwn,
      accuracy,
      gapClass,
      ...(recommendedOwn !== undefined ? { recommendedOwn } : {}),
      scored: true,
      engineStatus,
    });
  }

  // Scrape cited sources for framing analysis (capped: Gemini grounding now
  // contributes citations too, and every page is a Firecrawl call when uncached).
  const MAX_SCRAPES = 40;
  const allCitedUrls = new Set<string>();
  for (const result of results) {
    for (const url of result.chatgpt?.sourcesCited ?? []) allCitedUrls.add(url);
    for (const url of result.gemini?.sourcesCited ?? []) allCitedUrls.add(url);
    for (const url of result.aiOverview?.sourcesCited ?? []) allCitedUrls.add(url);
    for (const url of result.claude?.sourcesCited ?? []) allCitedUrls.add(url);
  }

  const citedSourceContent: Record<string, string> = {};
  if (allCitedUrls.size > 0) {
    const urls = [...allCitedUrls].filter((u) => !/vertexaisearch\.cloud\.google\.com/.test(u)).slice(0, MAX_SCRAPES);
    console.log(chalk.dim(`  Scraping ${urls.length} of ${allCitedUrls.size} cited sources...`));
    // Scrape in batches of 3 (cached 7d when SQLite is available)
    for (let i = 0; i < urls.length; i += 3) {
      const batch = urls.slice(i, i + 3);
      const scraped = await Promise.all(
        batch.map(async (url) => {
          try {
            const cached = getCachedScrape(siteId, url);
            if (cached) return cached;
          } catch (err: any) {
            // Native sqlite mismatch / missing bindings — continue without cache
            console.log(chalk.dim(`    Scrape cache read skipped: ${err.message?.slice(0, 80) ?? err}`));
          }
          const page = await scrapePage(url);
          if (page) {
            try {
              setCachedScrape(siteId, url, page);
            } catch {
              /* non-fatal */
            }
          }
          return page;
        }),
      );
      for (let j = 0; j < batch.length; j++) {
        if (scraped[j]) {
          citedSourceContent[batch[j]] = scraped[j]!.markdown;
        }
      }
    }
    console.log(
      chalk.dim(
        `  Scraped ${Object.keys(citedSourceContent).length}/${allCitedUrls.size} sources`,
      ),
    );
  }

  // Build snapshot and write outputs
  const scope = clusterFilter ? 'partial' : 'full';
  const snapshot = buildSnapshot(results, {
    panelId: panel?.panelId,
    scope,
    clusterFilter,
    brandName,
    engineErrors,
    trackedBrands,
  });
  snapshot.citedSourceContent = citedSourceContent;
  // Like with like: a --cluster run is never trended against the full panel.
  const previous = getComparableSnapshot(siteId, snapshot);
  const lastAny = getLastSnapshot(siteId);

  // Full scan (answer text, attributions) to aeo-scans/; metrics-only entry to history.
  const archivePath = writeScanArchive(siteId, snapshot);
  appendToHistory(siteId, snapshot);

  const markdown = generateMarkdownReport(siteId, snapshot, previous, lastAny);
  const reportPath = writeReport(siteId, markdown, { scope, cluster: clusterFilter });

  // Gap analysis: full scans own aeo-gaps.json (what hydrate reads); cluster
  // runs get their own file so they can never replace the panel analysis.
  try {
    const gaps = await analyzeGaps(results, citedSourceContent, brandName, competitors, siteId);
    const gapPath = writeGapFile(siteId, gaps, { scope, cluster: clusterFilter });
    if (scope === 'partial') {
      console.log(chalk.yellow(`  Partial scan — gap themes written to ${gapPath}; aeo-gaps.json (hydrate's input) untouched.`));
    }
    if (gaps.frameGaps?.length) {
      console.log(chalk.dim(`  ${gaps.frameGaps.length} prompt(s) mention us but are wrong, thin, or uncited — see "Mentioned but not winning" in the report`));
    }
    console.log(
      chalk.dim(
        `  Identified ${gaps.themes.length} gap themes from ${gaps.totalGapQueries} gap queries`,
      ),
    );
  } catch (err: any) {
    console.log(chalk.yellow(`  Gap analysis failed: ${err.message}`));
  }

  // Print summary
  const pct = (n: number | null | undefined) => (n == null ? 'n/a' : `${(n * 100).toFixed(1)}%`);
  const seg = snapshot.segments;
  console.log('\n' + chalk.bold('Results'));
  console.log('─'.repeat(50));
  console.log(`  Queries scanned:       ${snapshot.totalQueries}${snapshot.scoredQueries !== snapshot.totalQueries ? ` (${snapshot.scoredQueries} scored)` : ''}`);
  if (engineErrors.chatgpt || engineErrors.gemini || engineErrors.claude || engineErrors.aio) {
    console.log(chalk.yellow(`  Engine failures:       ChatGPT ${engineErrors.chatgpt} · Gemini ${engineErrors.gemini} · Claude ${engineErrors.claude} · AIO ${engineErrors.aio} (excluded from rates)`));
  }
  console.log(`  Overall ${site.displayName} mention: ${pct(snapshot.ownVisibility)}`);
  console.log(`    ChatGPT:             ${pct(snapshot.ownVisibilityByLlm.chatgpt)}`);
  console.log(`    Gemini:              ${pct(snapshot.ownVisibilityByLlm.gemini)}`);
  console.log(`    AI Overview:         ${pct(snapshot.ownVisibilityByLlm.aio ?? null)} (${snapshot.aioPresent ?? 0} present)`);
  if (snapshot.aioOwnDomainCitationRate != null) {
    console.log(`    AIO own-domain cite: ${pct(snapshot.aioOwnDomainCitationRate)}`);
  }
  if (snapshot.claudeAnswered) {
    console.log(`    Claude (separate):   ${pct(snapshot.ownVisibilityByLlm.claude ?? null)} (${snapshot.claudeAnswered} answered)`);
  }
  if (snapshot.recommendation) {
    const rec = snapshot.recommendation;
    console.log(`  Recommended (not just named): ${pct(rec.promptRate)} of prompts · first pick ${rec.firstPlace}/${rec.classifiedAnswers} ChatGPT|Gemini answers`);
  }
  if (seg.byWords) {
    console.log(`  Category vs buyer words: ${pct(seg.byWords.category.mentionRate)} (n=${seg.byWords.category.n}) vs ${pct(seg.byWords.buyer.mentionRate)} (n=${seg.byWords.buyer.n}) mention`);
  }
  if (snapshot.untrackedCompetitors?.length) {
    console.log(chalk.yellow(`  Untracked competitors: ${snapshot.untrackedCompetitors.map((c) => `${c.name} (${c.answers})`).join(', ')} — see report`));
  }
  console.log(`  Branded mention:       ${pct(seg.branded.mentionRate)} (n=${seg.branded.n})`);
  if (seg.branded.accuracyRate != null) {
    console.log(`  Branded accuracy:      ${pct(seg.branded.accuracyRate)}`);
  }
  console.log(
    `  Unbranded mention:     ${pct(seg.unbranded.mentionRate)} (n=${seg.unbranded.n})`,
  );
  console.log(
    `  Competitor-seeded:     ${pct(seg.competitorSeeded.mentionRate)} (n=${seg.competitorSeeded.n})`,
  );
  console.log(`  Own-domain citation:   ${pct(seg.ownDomainCitationRate)}`);
  console.log(
    `  Sentiment:             ${snapshot.sentiment.positive}+ / ${snapshot.sentiment.negative}- / ${snapshot.sentiment.neutral}~ / ${snapshot.sentiment.absent} absent`,
  );

  const gapBits = Object.entries(seg.gapClassCounts)
    .filter(([, c]) => c > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, c]) => `${k}=${c}`)
    .join(' · ');
  if (gapBits) console.log(`  Gap classes:           ${gapBits}`);

  if (previous) {
    const delta = snapshot.ownVisibility - previous.ownVisibility;
    const sign = delta >= 0 ? '+' : '';
    console.log(
      `  Trend:                 ${sign}${(delta * 100).toFixed(1)}pp vs ${previous.scannedAt.split('T')[0]} (same prompt set, n=${previous.totalQueries})`,
    );
  } else if (lastAny) {
    console.log(
      chalk.dim(`  Trend:                 n/a — last scan ${lastAny.scannedAt.split('T')[0]} (n=${lastAny.totalQueries}) is a different prompt set`),
    );
  }
  if (snapshot.scope === 'partial') {
    console.log(
      chalk.yellow(`  Partial scan (${snapshot.totalQueries} prompts) — excluded from full-panel trends and from health's AEO line.`),
    );
  }

  console.log('─'.repeat(50));

  const sovSorted = Object.entries(snapshot.shareOfVoice)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  if (sovSorted.length > 0) {
    console.log(chalk.dim('  Top brands by share of voice:'));
    for (const [brand, share] of sovSorted) {
      console.log(chalk.dim(`    ${brand.padEnd(20)} ${pct(share)}`));
    }
  }

  // Quick accuracy wins count
  const accurateWins = results.filter(
    (r) => r.mentionsOwn && accuracyIsGood(r.accuracy),
  ).length;
  console.log(chalk.dim(`  Accurate/partial mentions: ${accurateWins}/${results.length}`));

  console.log(`\n  Report: ${reportPath}`);
  console.log(`  Archive: ${archivePath}`);
  console.log(`  History: ${resolve(getSiteDir(siteId), 'aeo-history.json')}`);
  console.log(chalk.dim(`  Playbook: sites/${siteId}/research/aeo-prompt-playbook.md\n`));
}

// ── Entry Point ────────────────────────────────────────────────────────

async function main() {
  const siteArg = typeof args.site === 'string' ? args.site : undefined;
  const clusterArg = typeof args.cluster === 'string' ? args.cluster : undefined;
  const sites = siteArg ? [siteArg] : listSites();

  for (const siteId of sites) {
    await scanSite(siteId, clusterArg);
  }
}

main().catch(err => {
  console.error(chalk.red(`Fatal: ${err.message}`));
  process.exit(1);
});
