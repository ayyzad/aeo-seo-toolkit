/**
 * Glue for the marketing-site recs cover sheet: latest local artifacts + a
 * parsed is-agentic domain score. No paid APIs.
 */

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface ArtifactRef {
  kind: 'engagement' | 'page-meta' | 'indexation' | 'health-note';
  path: string | null;
  label: string;
}

export function latestMatching(dir: string, prefix: string, suffix = '.md'): string | null {
  if (!existsSync(dir)) return null;
  const names = readdirSync(dir)
    .filter((n) => n.startsWith(prefix) && n.endsWith(suffix))
    .sort();
  return names.length ? join(dir, names[names.length - 1]) : null;
}

export function collectSiteRecArtifacts(siteDir: string): ArtifactRef[] {
  const research = join(siteDir, 'research');
  const indexation = join(siteDir, 'indexation-snapshots');
  return [
    {
      kind: 'engagement',
      path: latestMatching(research, 'engagement-analysis-'),
      label: 'Post-click behaviour (GA4) — bounce, attention, CTA, device',
    },
    {
      kind: 'page-meta',
      path: existsSync(join(research, 'page-meta-proposals.md'))
        ? join(research, 'page-meta-proposals.md')
        : null,
      label: 'Non-blog title/description proposals (landing-page metadata)',
    },
    {
      kind: 'indexation',
      path: existsSync(join(indexation, 'latest.json'))
        ? join(indexation, 'latest.json')
        : latestMatching(indexation, '20', '.json'),
      label: 'Indexation + per-page agent readiness (markdown / JSON-LD)',
    },
  ];
}

export interface IsAgenticSummary {
  score: number | null;
  failures: Array<{ title: string; evidence?: string; fix?: string }>;
  rawOk: boolean;
  error?: string;
}

export function summarizeIsAgentic(raw: unknown): IsAgenticSummary {
  if (!raw || typeof raw !== 'object') {
    return { score: null, failures: [], rawOk: false, error: 'empty is-agentic payload' };
  }
  const obj = raw as Record<string, unknown>;
  const score =
    num(obj.score) ??
    num(obj.overall_score) ??
    num((obj.overall as Record<string, unknown> | undefined)?.score) ??
    null;

  const failRaw = (obj.failures ?? obj.failed ?? obj.issues ?? []) as unknown;
  const failures: IsAgenticSummary['failures'] = [];
  if (Array.isArray(failRaw)) {
    for (const f of failRaw.slice(0, 12)) {
      if (!f || typeof f !== 'object') continue;
      const row = f as Record<string, unknown>;
      const title = String(row.title ?? row.name ?? row.check ?? row.id ?? '').trim();
      if (!title) continue;
      failures.push({
        title,
        evidence: row.evidence ? String(row.evidence) : undefined,
        fix: row.fix ? String(row.fix) : row.recommendation ? String(row.recommendation) : undefined,
      });
    }
  }
  return { score, failures, rawOk: true };
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function renderSiteRecsMarkdown(input: {
  site: string;
  domain: string;
  generatedAt: string;
  artifacts: ArtifactRef[];
  agentic: IsAgenticSummary;
}): string {
  let md = `# Marketing-site recommendations — ${input.site}\n\n`;
  md += `_Generated ${input.generatedAt} for ${input.domain}. This is a cover sheet: it points at existing reports and the domain-level is-agentic score. It does not replace \`npm run health\` (search) or \`npm run engagement\` (post-click)._\n\n`;

  md += `## Do this next\n\n`;
  md += `| # | Source | Action |\n|---|--------|--------|\n`;
  md += `| 1 | Search visibility | \`npm run health\` — are we found? CTR waste, intent mix, AI referrals |\n`;
  md += `| 2 | Post-click | Read the engagement report. Copy/layout recs live there (CTA \`ct=\`, bounce on *entry* pages, device gap). Do not treat a legal page's 0% conversion as a failure. |\n`;
  md += `| 3 | Messaging on non-blog pages | Apply accepted rows from page-meta proposals in the landing repo \`metadata\` export |\n`;
  md += `| 4 | Agent readiness | \`npx is-agentic ${input.domain}\` is DOMAIN-level. Per-page markdown/JSON-LD is \`npm run indexation -- --agent-check\` |\n\n`;

  md += `## Artifacts\n\n`;
  for (const a of input.artifacts) {
    md += `- **${a.label}:** ${a.path ? `\`${a.path}\`` : '_missing — run the matching command_'}\n`;
  }
  md += `\n`;

  md += `## is-agentic (${input.domain})\n\n`;
  if (!input.agentic.rawOk) {
    md += `${input.agentic.error ?? 'is-agentic did not return a report.'} Re-run: \`npx is-agentic ${input.domain} --json\`.\n\n`;
  } else {
    md += input.agentic.score != null ? `Score: **${input.agentic.score}**\n\n` : `Score: not in payload (see raw JSON).\n\n`;
    if (input.agentic.failures.length) {
      md += `| Check | Fix |\n|------|-----|\n`;
      for (const f of input.agentic.failures) {
        md += `| ${f.title.replace(/\|/g, '/')} | ${(f.fix ?? f.evidence ?? '').replace(/\|/g, '/')} |\n`;
      }
      md += `\n`;
    } else {
      md += `No failures listed in the payload.\n\n`;
    }
  }

  md += `## Guardrails\n\n`;
  md += `- **Health vs engagement vs is-agentic answer different questions.** Mixing bounce with rankings, or a domain score with a single blog post, is how this analysis goes wrong.\n`;
  md += `- **is-agentic cannot see a new post that stopped serving \`text/markdown\` or lost Article JSON-LD.** That is why indexation \`--agent-check\` exists.\n`;
  md += `- **Copy recs for \`/blog/\` posts are \`optimize-meta\` / \`optimize-content\`, not page-meta.** page-meta is the product/marketing routes in the landing repo.\n`;
  return md;
}
