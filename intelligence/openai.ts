import OpenAI from 'openai';
import { getConfig } from '../shared/config.js';
import { extractOpenAIOutput, type EngineAnswer } from './aeo/citations.js';


// The panel proxies whatever ChatGPT is serving consumer chat right now.
// `chat-latest` is documented only as "the latest Instant model currently used
// in ChatGPT" — tier (Free vs paid) is unstated. Pin with AEO_CHATGPT_MODEL
// so a silent alias roll cannot move the baseline.
const CHATGPT_MODEL = process.env.AEO_CHATGPT_MODEL || 'chat-latest';
let _client: OpenAI | null = null;

function getClient(): OpenAI {
  if (!_client) {
    const { openai } = getConfig();
    if (!openai.apiKey) {
      throw new Error('OPENAI_API_KEY is required for AEO scan');
    }
    _client = new OpenAI({ apiKey: openai.apiKey, timeout: 120_000 });
  }
  return _client;
}

export function isOpenAIConfigured(): boolean {
  return !!getConfig().openai.apiKey;
}

/**
 * Query ChatGPT with web search via the Responses API. Returns the answer text
 * plus its `url_citation` annotations as citations and sentence-level
 * attributions — previously only markdown links inside the text were kept.
 */
export async function askChatGPTWithSearch(query: string): Promise<EngineAnswer> {
  const client = getClient();

  const response = await client.responses.create({
    model: CHATGPT_MODEL,
    tools: [{ type: 'web_search_preview' }],
    input: query,
  });

  return extractOpenAIOutput(response.output);
}
