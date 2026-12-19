import Anthropic from '@anthropic-ai/sdk';
import { optional } from '../config.js';

/**
 * One place that decides how the engine reaches Claude.
 *
 * - Direct (the local default): api.anthropic.com with ANTHROPIC_API_KEY
 *   (ENGINE_ANTHROPIC_API_KEY in a cloud session, see config.ts).
 * - Gateway: set CLAUDE_VIA_AI_GATEWAY=1 and every engine Claude call goes to
 *   Vercel AI Gateway's Anthropic Messages endpoint instead. Same request and
 *   response shape, so prompt caching (cache_control), web search and usage
 *   fields come back as before; only the model ids change (anthropic/…, dots).
 *
 * In a cloud environment the gateway key is a network secret: the agent proxy
 * adds it to requests for ai-gateway.vercel.sh, and the process never sees it.
 * So in gateway mode a missing key is not an error: the client sends a
 * placeholder x-api-key, and the gateway uses the proxy's Authorization header
 * (it prefers Authorization over x-api-key). Locally, AI_GATEWAY_API_KEY or
 * VERCEL_AI_GATEWAY_KEY (the names intel-brief already reads) is used.
 */

export const AI_GATEWAY_BASE_URL = 'https://ai-gateway.vercel.sh';
/** Sent when the real key is a network secret the proxy attaches outside the VM. */
const NETWORK_SECRET_PLACEHOLDER = 'held-as-network-secret';

export type ClaudeRoute = 'direct' | 'gateway';

export function claudeRoute(): ClaudeRoute {
  const flag = optional('CLAUDE_VIA_AI_GATEWAY', '').trim().toLowerCase();
  return flag === '1' || flag === 'true' || flag === 'yes' ? 'gateway' : 'direct';
}

function gatewayKey(): string {
  return optional('AI_GATEWAY_API_KEY', '') || optional('VERCEL_AI_GATEWAY_KEY', '');
}

/** True when a Claude call can be attempted: the gateway route always, the direct route only with a key. */
export function isClaudeConfigured(): boolean {
  return claudeRoute() === 'gateway' || !!optional('ANTHROPIC_API_KEY', '');
}

/** Human-readable description of the route, for logs and `doctor`. Never includes a key. */
export function describeClaudeRoute(): string {
  if (claudeRoute() === 'direct') return 'direct (api.anthropic.com, ANTHROPIC_API_KEY)';
  return gatewayKey()
    ? 'AI Gateway (ai-gateway.vercel.sh, key from env)'
    : 'AI Gateway (ai-gateway.vercel.sh, key expected as a network secret)';
}

/**
 * Model id for the active route. The engine names models the Anthropic way
 * (`claude-sonnet-4-6`); the gateway wants `anthropic/claude-sonnet-4.6`.
 * An id that already has a provider prefix passes through unchanged.
 */
export function routeModel(model: string, route: ClaudeRoute = claudeRoute()): string {
  if (route === 'direct' || model.includes('/')) return model;
  const undated = model.replace(/-\d{8}$/, '');
  return `anthropic/${undated.replace(/-(\d{1,2})-(\d{1,2})$/, '-$1.$2')}`;
}

/** A new Anthropic SDK client for the active route. Callers cache it. */
export function createClaudeClient(options: { timeout?: number } = {}): Anthropic {
  if (claudeRoute() === 'gateway') {
    return new Anthropic({
      apiKey: gatewayKey() || NETWORK_SECRET_PLACEHOLDER,
      // Never forward a session's ANTHROPIC_AUTH_TOKEN: the gateway would prefer it to our key.
      authToken: null,
      // Explicit, so a session's ANTHROPIC_BASE_URL can't redirect gateway traffic.
      baseURL: AI_GATEWAY_BASE_URL,
      ...options,
    });
  }
  const apiKey = optional('ANTHROPIC_API_KEY', '');
  if (!apiKey) {
    throw new Error(
      'Missing ANTHROPIC_API_KEY (ENGINE_ANTHROPIC_API_KEY in a cloud session). ' +
        'Or set CLAUDE_VIA_AI_GATEWAY=1 to send Claude calls through Vercel AI Gateway.',
    );
  }
  return new Anthropic({ apiKey, ...options });
}
