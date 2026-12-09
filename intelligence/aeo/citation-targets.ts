/**
 * Domains engines cite on prompts we miss — the AEO outreach list.
 * Extracted from the markdown report so prospecting can reuse the same ranking.
 */

export interface CitationTarget {
  domain: string;
  missedPrompts: number;
  promptIds: string[];
  examplePrompt: string;
  alsoOnWins: number;
}

interface ProviderLike {
  citedDomains?: string[];
  sourcesCited: string[];
}

interface ResultLike {
  scored?: boolean;
  promptId: string;
  question: string;
  mentionsOwn: boolean;
  chatgpt: ProviderLike | null;
  gemini: ProviderLike | null;
  aiOverview?: ProviderLike | null;
}

function hostOf(u: string): string | null {
  try {
    return new URL(u).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
}

function domainsOf(p: ProviderLike | null): string[] {
  if (!p) return [];
  const list = p.citedDomains?.length
    ? p.citedDomains
    : p.sourcesCited.map(hostOf).filter((d): d is string => !!d);
  return [...new Set(list.map((d) => d.replace(/^www\./, '').toLowerCase()))];
}

export function citationTargetsFromSnapshot(
  snapshot: { results: ResultLike[]; brandName?: string },
  limit = 12,
): CitationTarget[] {
  // The brand's own domains are excluded from targets; without a brand name nothing is excluded.
  const own = (snapshot.brandName ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const onMisses = new Map<string, { prompts: Set<string>; example: string }>();
  const onWins = new Map<string, number>();

  for (const r of snapshot.results) {
    if (r.scored === false) continue;
    const domains = new Set([...domainsOf(r.chatgpt), ...domainsOf(r.gemini), ...domainsOf(r.aiOverview ?? null)]);
    for (const d of domains) {
      if (own && d.replace(/[^a-z0-9]/g, '').includes(own)) continue;
      if (r.mentionsOwn) {
        onWins.set(d, (onWins.get(d) ?? 0) + 1);
      } else {
        const cur = onMisses.get(d) ?? { prompts: new Set<string>(), example: r.question };
        cur.prompts.add(r.promptId);
        onMisses.set(d, cur);
      }
    }
  }

  return [...onMisses.entries()]
    .sort((a, b) => b[1].prompts.size - a[1].prompts.size)
    .slice(0, limit)
    .map(([domain, v]) => ({
      domain,
      missedPrompts: v.prompts.size,
      promptIds: [...v.prompts],
      examplePrompt: v.example,
      alsoOnWins: onWins.get(domain) ?? 0,
    }));
}
