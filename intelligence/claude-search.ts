import Anthropic from '@anthropic-ai/sdk';
import { optional } from '../shared/config.js';
import { extractClaudeOutput, type EngineAnswer } from './aeo/citations.js';

// The panel proxies what a consumer gets from Claude: the current Sonnet with
// web search, the model behind the free claude.ai tier. Pin with
// AEO_CLAUDE_MODEL so a model change never moves the baseline silently.
export const CLAUDE_AEO_MODEL = process.env.AEO_CLAUDE_MODEL || 'claude-sonnet-5-5';
const WEB_SEARCH_TOOL = { type: 'web_search_20260209', name: 'web_search', max_uses: 5 } as const;
/** A long search can pause the turn server-side; resume it at most this many times. */
const MAX_CONTINUATIONS = 3;

let _client: Anthropic | null = null;

function getClient(): Anthropic {
  if (!_client) {
    const apiKey = optional('ANTHROPIC_API_KEY', '');
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY is required for the Claude AEO engine');
    _client = new Anthropic({ apiKey, timeout: 180_000 });
  }
  return _client;
}

/** Skip the engine cleanly (never fail the scan) when no key is set. */
export function isClaudeSearchConfigured(): boolean {
  return !!optional('ANTHROPIC_API_KEY', '');
}

/**
 * Ask Claude the panel question as a user would, with web search on. No system
 * prompt: a consumer chat has none of ours. Sampling parameters are left at the
 * model default (current models reject non-default values).
 */
export async function askClaudeWithSearch(query: string): Promise<EngineAnswer> {
  const client = getClient();
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: query }];
  const content: Anthropic.ContentBlock[] = [];

  for (let turn = 0; turn <= MAX_CONTINUATIONS; turn++) {
    const response = await client.messages.create({
      model: CLAUDE_AEO_MODEL,
      max_tokens: 16000,
      tools: [WEB_SEARCH_TOOL],
      messages,
    });
    content.push(...response.content);
    if (response.stop_reason === 'refusal') throw new Error('refusal');
    if (response.stop_reason !== 'pause_turn') break;
    // Resume a paused server-tool turn by sending the partial assistant turn back.
    messages.push({ role: 'assistant', content: response.content });
  }

  return extractClaudeOutput(content);
}
