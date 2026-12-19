import type Anthropic from '@anthropic-ai/sdk';
import { recordLlmUsage } from '../db.js';
import { createClaudeClient, routeModel } from './claude-client.js';

let _client: Anthropic | null = null;

function getClient(): Anthropic {
  if (!_client) {
    _client = createClaudeClient();
  }
  return _client;
}

export const SONNET_MODEL = 'claude-sonnet-4-6';
/** Cheaper/faster model for mechanical tasks (classification, 1-line rewrites, sentiment). */
export const HAIKU_MODEL = 'claude-haiku-4-5';
/** Highest-judgment model — reserve for tasks where being wrong is expensive (fact-checking). */
export const OPUS_MODEL = 'claude-opus-5';

/**
 * Models that reject `temperature` / `top_p` / `top_k` with a 400. Opus 4.7 and
 * later steer through prompting instead of sampling parameters, so the parameter
 * has to be omitted rather than defaulted.
 */
const NO_SAMPLING_PARAMS = new Set<string>([OPUS_MODEL]);

/** USD per million tokens [input, output]; cache reads bill at 10% of input. */
const PRICE_PER_M: Record<string, [number, number]> = {
  [SONNET_MODEL]: [3, 15],
  [HAIKU_MODEL]: [1, 5],
  [OPUS_MODEL]: [15, 75],
};

export function estimateCostUsd(model: string, usage: { input: number; output: number; cacheRead: number; cacheWrite: number }): number {
  const [inP, outP] = PRICE_PER_M[model] ?? PRICE_PER_M[SONNET_MODEL];
  return (usage.input * inP + usage.cacheWrite * inP * 1.25 + usage.cacheRead * inP * 0.1 + usage.output * outP) / 1_000_000;
}

interface UsageContext {
  siteId: string;
  runId: number | null;
  stage: string | null;
}
let usageContext: UsageContext | null = null;
const sessionUsage = { calls: 0, input: 0, output: 0, cacheRead: 0, costUsd: 0 };

/** Attribute subsequent Claude calls to a pipeline run/stage (persisted to llm_usage). */
export function setUsageContext(ctx: UsageContext | null): void {
  usageContext = ctx;
}

/** Totals for this process, whether or not a run context was set. */
export function getSessionUsage(): typeof sessionUsage {
  return { ...sessionUsage };
}

export async function askClaude(
  systemPrompt: string,
  userPrompt: string,
  options?: { maxTokens?: number; temperature?: number; model?: string; cachePrefix?: string },
): Promise<string> {
  const client = getClient();
  // When a stable `cachePrefix` is supplied, send `system` as two blocks and mark
  // the prefix ephemeral so Anthropic prompt-caches it across calls (verify hits
  // via response.usage.cache_read_input_tokens). Falls back to a plain string.
  const system = options?.cachePrefix
    ? [
        { type: 'text' as const, text: options.cachePrefix, cache_control: { type: 'ephemeral' as const } },
        { type: 'text' as const, text: systemPrompt },
      ]
    : systemPrompt;
  const model = options?.model ?? SONNET_MODEL;
  const response = await client.messages.create({
    model: routeModel(model),
    max_tokens: options?.maxTokens ?? 8192,
    ...(NO_SAMPLING_PARAMS.has(model) ? {} : { temperature: options?.temperature ?? 0.7 }),
    system,
    messages: [{ role: 'user', content: userPrompt }],
  });

  const u = response.usage as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } | undefined;
  if (u) {
    const usage = {
      input: u.input_tokens ?? 0,
      output: u.output_tokens ?? 0,
      cacheRead: u.cache_read_input_tokens ?? 0,
      cacheWrite: u.cache_creation_input_tokens ?? 0,
    };
    const costUsd = estimateCostUsd(model, usage);
    sessionUsage.calls++;
    sessionUsage.input += usage.input;
    sessionUsage.output += usage.output;
    sessionUsage.cacheRead += usage.cacheRead;
    sessionUsage.costUsd += costUsd;
    if (usageContext) {
      try {
        recordLlmUsage(usageContext.siteId, {
          runId: usageContext.runId,
          stage: usageContext.stage,
          model,
          inputTokens: usage.input,
          outputTokens: usage.output,
          cacheReadTokens: usage.cacheRead,
          cacheWriteTokens: usage.cacheWrite,
          costUsd,
        });
      } catch {
        /* telemetry must never break a stage */
      }
    }
  }

  // A truncated article or brief used to be saved as if complete.
  if (response.stop_reason === 'max_tokens') {
    throw new Error(
      `Claude response truncated at max_tokens=${options?.maxTokens ?? 8192} (${model}) — raise maxTokens or shorten the prompt`,
    );
  }

  const textBlock = response.content.find((b) => b.type === 'text');
  if (!textBlock || textBlock.type !== 'text') {
    throw new Error('No text response from Claude');
  }
  return textBlock.text;
}

/**
 * Scan `text` for the first balanced {...} or [...] region, respecting strings
 * and escapes. Returns null if no balanced region is found (e.g. the response
 * was truncated mid-JSON).
 */
function extractBalancedJson(text: string): string | null {
  const start = text.search(/[{[]/);
  if (start === -1) return null;
  const open = text[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === open) depth++;
    else if (ch === close && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

/**
 * Best-effort parse of JSON from an LLM response. Tries, in order: a fenced
 * ```json code block, the first balanced brace/bracket region, then the raw
 * trimmed text. Returns undefined if none of them parse.
 */
export function tryParseJson<T>(text: string): T | undefined {
  const candidates: string[] = [];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const balanced = extractBalancedJson(text);
  if (balanced) candidates.push(balanced);
  candidates.push(text.trim());
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as T;
    } catch {
      /* try the next candidate */
    }
  }
  return undefined;
}

export async function askClaudeJson<T>(
  systemPrompt: string,
  userPrompt: string,
  options?: { maxTokens?: number; temperature?: number; model?: string; cachePrefix?: string },
): Promise<T> {
  const text = await askClaude(systemPrompt, userPrompt, options);
  const parsed = tryParseJson<T>(text);
  if (parsed !== undefined) return parsed;

  // One repair attempt: re-ask for strict JSON at temperature 0.
  const repairText = await askClaude(
    systemPrompt,
    `${userPrompt}\n\nIMPORTANT: Respond with ONLY valid JSON — no prose, explanation, or markdown code fences.`,
    { maxTokens: options?.maxTokens, temperature: 0, model: options?.model, cachePrefix: options?.cachePrefix },
  );
  const repaired = tryParseJson<T>(repairText);
  if (repaired !== undefined) return repaired;

  throw new Error(
    'askClaudeJson: could not parse JSON from Claude after one repair attempt. ' +
      `First 500 chars of response:\n${repairText.slice(0, 500)}`,
  );
}
