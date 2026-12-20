import chalk from 'chalk';
import { isOpenAIConfigured, askChatGPTWithSearch } from '../openai.js';
import { askGeminiWithSearch } from '../gemini-text.js';
import { getAiOverview, isDataForSeoConfigured } from '../../shared/lib/dataforseo.js';
import { isGoogleGoto } from '../../shared/lib/google-goto.js';
import { askClaudeWithSearch, isClaudeSearchConfigured } from '../claude-search.js';
import { extractInlineUrls, hostnameOf, type Attribution, type Citation } from './citations.js';
import { summarizeBrandMentions, type BrandMatcher } from './brands.js';

/** `claude` and `aio` are scored separately from the ChatGPT|Gemini baseline. */
export type Provider = 'chatgpt' | 'gemini' | 'claude' | 'aio';

export interface LlmResult {
  provider: Provider;
  text: string;
  mentionsOwn: boolean;
  /** Index of the first own-brand mention, for the accuracy window. */
  ownMentionIndex: number | null;
  brandsMentioned: string[];
  /** Same-name companies the answer described instead of us (see brands.json notConfusedWith). */
  confusedWith: string[];
  /** Engine citations first, then links found in the text. */
  urlsCited: string[];
  citations: Citation[];
  attributions: Attribution[];
  /** Hostnames of everything cited (resolved for redirect URLs). */
  citedDomains: string[];
}

export type ProviderOutcome =
  | { ok: true; provider: Provider; result: LlmResult }
  | { ok: false; provider: Provider; error: string };

export { extractInlineUrls as extractUrls };

export function scoreCitationGap(results: LlmResult[]): 'high' | 'medium' | 'low' {
  if (results.length === 0) return 'high';
  const mentionCount = results.filter((r) => r.mentionsOwn).length;
  if (mentionCount === 0) return 'high';
  if (mentionCount < results.length) return 'medium';
  return 'low';
}

/**
 * Ask one engine and score the answer. Failures and empty answers are
 * reported as outcomes, not as "brand not mentioned" — an engine that errored
 * used to be counted as a miss and fed to gap analysis.
 */
export async function queryProvider(
  provider: 'chatgpt' | 'gemini' | 'claude',
  question: string,
  matchers: BrandMatcher[],
): Promise<ProviderOutcome> {
  if (provider === 'claude' && !isClaudeSearchConfigured()) {
    return { ok: false, provider, error: 'not-configured' };
  }
  try {
    const answer =
      provider === 'chatgpt'
        ? await askChatGPTWithSearch(question)
        : provider === 'claude'
          ? await askClaudeWithSearch(question)
          : await askGeminiWithSearch(question);
    if (!answer.text.trim()) {
      console.log(chalk.dim(`    Warning: ${provider} returned an empty answer`));
      return { ok: false, provider, error: 'empty response' };
    }

    const mentions = summarizeBrandMentions(answer.text, matchers);
    const inline = extractInlineUrls(answer.text);
    const urlsCited = [...new Set([...answer.citations.map((c) => c.url), ...inline])];
    const citedDomains = [
      ...new Set(
        [...answer.citations.map((c) => c.domain), ...inline.map(hostnameOf)].filter((d): d is string => !!d),
      ),
    ];

    return {
      ok: true,
      provider,
      result: {
        provider,
        text: answer.text,
        mentionsOwn: mentions.mentionsOwn,
        ownMentionIndex: mentions.ownIndex,
        brandsMentioned: mentions.competitors,
        confusedWith: mentions.confusedWith,
        urlsCited,
        citations: answer.citations,
        attributions: answer.attributions.slice(0, 40),
        citedDomains,
      },
    };
  } catch (err: any) {
    const error = String(err?.message ?? err).slice(0, 200);
    console.log(chalk.dim(`    Warning: ${provider} failed: ${error}`));
    return { ok: false, provider, error };
  }
}

export { isOpenAIConfigured };
export { isClaudeSearchConfigured };
export { isDataForSeoConfigured };

/**
 * Google AI Overview for one prompt, through Firecrawl (Cloro Google search with the overview, 7 credits).
 *
 * `error: 'not-configured'` → engine skipped (no credentials).
 * `error: 'no-overview'` → Google served no overview. That is not a miss —
 * callers must score mention/citation only among overviews that were present.
 */
export async function queryAiOverview(
  question: string,
  matchers: BrandMatcher[],
): Promise<ProviderOutcome> {
  if (!isDataForSeoConfigured()) {
    return { ok: false, provider: 'aio', error: 'not-configured' };
  }
  try {
    const aio = await getAiOverview(question);
    if (!aio.present) {
      return { ok: false, provider: 'aio', error: 'no-overview' };
    }

    const mentions = summarizeBrandMentions(aio.markdown, matchers);
    const urlsCited = aio.references.map((r) => r.url);
    const citedDomains = [...new Set(aio.references.map((r) => r.domain).filter(Boolean))];
    const inline = extractInlineUrls(aio.markdown).filter((u) => !isGoogleGoto(u));
    const allUrls = [...new Set([...urlsCited, ...inline])];
    const allDomains = [
      ...new Set([...citedDomains, ...inline.map(hostnameOf).filter((d): d is string => !!d)]),
    ];

    return {
      ok: true,
      provider: 'aio',
      result: {
        provider: 'aio',
        text: aio.markdown,
        mentionsOwn: mentions.mentionsOwn,
        ownMentionIndex: mentions.ownIndex,
        brandsMentioned: mentions.competitors,
        confusedWith: mentions.confusedWith,
        urlsCited: allUrls,
        citations: aio.references.map((r) => ({ url: r.url, title: r.title, domain: r.domain })),
        attributions: aio.references.slice(0, 40).map((r) => ({
          text: r.title || r.url,
          urls: [r.url],
        })),
        citedDomains: allDomains,
      },
    };
  } catch (err: any) {
    const error = String(err?.message ?? err).slice(0, 200);
    console.log(chalk.dim(`    Warning: aio failed: ${error}`));
    return { ok: false, provider: 'aio', error };
  }
}
