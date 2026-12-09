/**
 * Turn AEO citation targets + optional backlink summaries + resource SERPs
 * into an outreach table. Contact details are NEVER invented here.
 */

import type { CitationTarget } from './aeo/citation-targets.js';
import type { BacklinkSummary } from '../shared/lib/dataforseo.js';

export interface ProspectRow {
  domain: string;
  missedPrompts: number;
  alsoOnWins: number;
  examplePrompt: string;
  angle: string;
  referringDomains: number | null;
  backlinkRank: number | null;
  resourceUrls: string[];
}

export function prospectAngle(t: CitationTarget): string {
  if (t.alsoOnWins > 0) {
    return 'They already cite sources we win with — pitch a better/current page for the missed prompts';
  }
  if (t.missedPrompts >= 3) {
    return 'Repeat citation source on category prompts we miss — resource/list inclusion or original data';
  }
  return 'One-off citation — only chase if the page is a listicle, roundup, or stats post';
}

export function buildProspectRows(
  targets: CitationTarget[],
  backlinks: Map<string, BacklinkSummary | null>,
  resourceUrls: Map<string, string[]>,
): ProspectRow[] {
  return targets.map((t) => {
    const bl = backlinks.get(t.domain);
    return {
      domain: t.domain,
      missedPrompts: t.missedPrompts,
      alsoOnWins: t.alsoOnWins,
      examplePrompt: t.examplePrompt,
      angle: prospectAngle(t),
      referringDomains: bl?.referringDomains ?? null,
      backlinkRank: bl?.rank ?? null,
      resourceUrls: resourceUrls.get(t.domain) ?? [],
    };
  });
}

export function resourceQueries(examplePrompt: string): string[] {
  const seed = examplePrompt.replace(/\?+$/, '').trim();
  if (!seed) return [];
  const stripped = seed.replace(/^best\s+/i, '');
  return [`${stripped} resources`, `best ${stripped}`];
}

export function renderProspectMarkdown(rows: ProspectRow[], generatedAt: string): string {
  let md = `# Citation / link prospects\n\n`;
  md += `_Generated ${generatedAt}. From the last full AEO scan — domains engines cited on prompts we missed. Do not invent emails; visit the page for a contact path._\n\n`;
  md += `| Domain | Missed | Also on wins | Referring domains | Angle |\n`;
  md += `|--------|--------:|-------------:|------------------:|-------|\n`;
  for (const r of rows) {
    md += `| ${r.domain} | ${r.missedPrompts} | ${r.alsoOnWins} | ${r.referringDomains ?? '—'} | ${r.angle} |\n`;
  }
  md += `\n`;
  for (const r of rows) {
    if (!r.resourceUrls.length && !r.examplePrompt) continue;
    md += `## ${r.domain}\n\n`;
    md += `Example missed prompt: _${r.examplePrompt}_\n\n`;
    if (r.resourceUrls.length) {
      md += `Resource / listicle URLs:\n`;
      for (const u of r.resourceUrls) md += `- ${u}\n`;
      md += `\n`;
    }
  }
  return md;
}
