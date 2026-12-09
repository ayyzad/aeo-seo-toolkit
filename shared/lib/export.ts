import { mkdirSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { getRun, getArticle, getRunUsage } from '../db.js';

export function exportRun(siteId: string, runId: number): string {
  const run = getRun(siteId, runId);
  if (!run) throw new Error(`Run #${runId} not found`);

  const article = getArticle(siteId, runId);
  const dirName = `${run.type}-run-${runId}`;
  const outDir = resolve(process.cwd(), 'output', siteId, dirName);
  mkdirSync(outDir, { recursive: true });

  // Summary
  let summary = `# Pipeline Run #${run.id} Summary\n\n`;
  summary += `- **Site:** ${run.site}\n`;
  summary += `- **Type:** ${run.type}\n`;
  summary += `- **Keywords:** ${run.keywords || 'N/A'}\n`;
  summary += `- **Questions:** ${run.questions || 'N/A'}\n`;
  summary += `- **Products:** ${run.products || 'N/A'}\n`;
  summary += `- **Author:** ${run.author}\n`;
  summary += `- **Status:** ${run.status}\n`;
  summary += `- **Started:** ${run.createdAt}\n`;
  summary += `- **Completed:** ${run.updatedAt}\n`;
  summary += `- **Last stage:** ${run.lastCompletedStage || 'none'}\n`;
  if (article.draftPath) summary += `- **Draft file:** ${article.draftPath}\n`;
  if (run.errorMessage) {
    summary += `- **Error:** ${run.errorMessage}\n`;
  }

  // Usage (what the run cost)
  const usage = getRunUsage(siteId, runId);
  if (usage.calls > 0) {
    summary += `- **Claude usage:** ${usage.calls} calls · ${usage.inputTokens} in / ${usage.outputTokens} out · cache reads ${usage.cacheReadTokens} · ≈$${usage.costUsd.toFixed(3)}\n`;
    for (const [stage, cost] of Object.entries(usage.byStage)) summary += `  - ${stage}: $${cost.toFixed(3)}\n`;
  }
  writeFileSync(resolve(outDir, '00-summary.md'), summary);

  // Research (persisted research_data — the SERP cache expires after 24h)
  const research_ = article.researchData;
  const serpData = research_?.serp ?? null;
  const query = research_?.query || run.questions || run.keywords || '';
  if (serpData) {
    let research = '# Stage 1: Research\n\n';
    research += `## Search Query\n\`${query}\`\n\n`;
    research += '## Top SERP Results\n';
    (serpData.organic || []).forEach((r: any, i: number) => {
      research += `\n### ${i + 1}. ${r.title}\n- **URL:** ${r.url}\n- **Snippet:** ${r.snippet}\n`;
    });
    research += '\n## People Also Ask\n';
    (serpData.peopleAlsoAsk || []).forEach((q: string) => {
      research += `- ${q}\n`;
    });
    research += '\n## Related Searches\n';
    (serpData.relatedSearches || []).forEach((s: string) => {
      research += `- ${s}\n`;
    });
    const pages = research_?.scrapedPages ?? [];
    if (pages.length) {
      research += '\n## Scraped Sources\n';
      for (const p of pages) research += `- [${p.title}](${p.url}) — ${p.markdown?.length ?? 0} chars\n`;
    }
    for (const sup of research_?.supplementarySearches ?? []) {
      research += `\n## Claim check: ${sup.claim}\n`;
      for (const p of sup.scrapedPages) research += `- [${p.title}](${p.url})\n`;
    }
    writeFileSync(resolve(outDir, '01-research.md'), research);
  }

  // Verify (what got cited, what didn't, what the fact-check flagged)
  const vr = article.verifyReport;
  if (vr) {
    let md = '# Stage 5: Verify\n\n';
    md += `- Checkable claims: ${vr.claims}\n- Cited: ${vr.cited.length}\n- Still uncited: ${vr.uncited.length}\n- Suspect: ${vr.suspect.length}\n`;
    if (vr.factCheckError) md += `\n> **Fact-check failed:** ${vr.factCheckError} — the uncited claims below are unreviewed.\n`;
    if (vr.cited.length) {
      md += '\n## Cited\n';
      for (const c of vr.cited) md += `- ${c.sentence}\n  - ${c.url} (${c.via})\n`;
    }
    if (vr.suspect.length) {
      md += '\n## Suspect\n';
      for (const s of vr.suspect) md += `- [${s.severity}] ${s.claim}\n  - ${s.reason}\n`;
    }
    if (vr.uncited.length) {
      md += '\n## Uncited (not flagged)\n';
      for (const u of vr.uncited) md += `- ${u}\n`;
    }
    writeFileSync(resolve(outDir, '05-verify.md'), md);
  }

  // Brief
  if (article.brief) {
    const brief = article.brief;
    let briefMd = '# Stage 2: Content Brief\n\n';
    briefMd += `## Title\n${brief.title}\n\n`;
    briefMd += `## Target Keyword\n${brief.targetKeyword}\n\n`;
    briefMd += `## LSI Keywords\n${brief.lsiKeywords.map((k: string) => `- ${k}`).join('\n')}\n\n`;
    briefMd += `## Excerpt\n${brief.excerpt}\n\n`;
    briefMd += `## Heading Outline\n${brief.headingOutline.map((h: string) => `- ${h}`).join('\n')}\n\n`;
    if (brief.keyTakeaways?.length) {
      briefMd += `## Key Takeaways\n${brief.keyTakeaways.map((t: string) => `- ${t}`).join('\n')}\n\n`;
    }
    briefMd += `## Unique Angle\n${brief.uniqueAngle}\n\n`;
    briefMd += `## Competitor Gaps\n${brief.competitorGaps.map((g: string) => `- ${g}`).join('\n')}\n`;
    writeFileSync(resolve(outDir, '02-brief.md'), briefMd);
  }

  // Article: the LLM draft as handed off, and the body as it stands now
  // (the human rewrite once the run has read it back).
  if (article.draftMarkdown) {
    writeFileSync(resolve(outDir, '03-draft.md'), `# Stage 3: LLM draft (handed off)\n\n${article.draftMarkdown}`);
  }
  if (article.articleMarkdown) {
    const rewritten = article.draftMarkdown && article.articleMarkdown !== article.draftMarkdown;
    writeFileSync(
      resolve(outDir, '03-article.md'),
      `# ${rewritten ? 'Body (human rewrite)' : 'Stage 3: Generated Article'}\n\n${article.articleMarkdown}`,
    );
  }

  // FAQ
  if (article.faq && article.faq.length > 0) {
    let faqMd = '# Stage 4: FAQ (Structured Data)\n\n';
    article.faq.forEach((item: any, i: number) => {
      faqMd += `## Q${i + 1}: ${item.question}\n\n${item.answer}\n\n`;
    });
    writeFileSync(resolve(outDir, '04-faq.md'), faqMd);
  }

  return outDir;
}
