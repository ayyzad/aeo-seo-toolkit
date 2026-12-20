import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { optional } from '../../config.js';
import {
  AI_GATEWAY_BASE_URL,
  claudeRoute,
  createClaudeClient,
  describeClaudeRoute,
  isClaudeConfigured,
  routeModel,
} from '../claude-client.js';

const KEYS = ['CLAUDE_VIA_AI_GATEWAY', 'AI_GATEWAY_API_KEY', 'VERCEL_AI_GATEWAY_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
let saved: Record<string, string | undefined>;

// Load .env now, so it cannot refill the keys a test clears (config loads it once, on first read).
beforeAll(() => optional('ANTHROPIC_API_KEY', ''));
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('routeModel', () => {
  it('leaves model ids alone on the direct route', () => {
    expect(routeModel('claude-sonnet-4-6', 'direct')).toBe('claude-sonnet-4-6');
  });

  it('maps engine ids to AI Gateway ids', () => {
    expect(routeModel('claude-sonnet-4-6', 'gateway')).toBe('anthropic/claude-sonnet-4.6');
    expect(routeModel('claude-haiku-4-5', 'gateway')).toBe('anthropic/claude-haiku-4.5');
    expect(routeModel('claude-sonnet-5-5', 'gateway')).toBe('anthropic/claude-sonnet-5.5');
    expect(routeModel('claude-opus-5', 'gateway')).toBe('anthropic/claude-opus-5');
    expect(routeModel('claude-haiku-4-5-20251001', 'gateway')).toBe('anthropic/claude-haiku-4.5');
  });

  it('passes an id that already names a provider through', () => {
    expect(routeModel('anthropic/claude-opus-5.5', 'gateway')).toBe('anthropic/claude-opus-5.5');
  });
});

describe('route selection', () => {
  it('defaults to direct, which needs ANTHROPIC_API_KEY', () => {
    expect(claudeRoute()).toBe('direct');
    expect(isClaudeConfigured()).toBe(false);
    expect(() => createClaudeClient()).toThrow(/ANTHROPIC_API_KEY/);
    process.env.ANTHROPIC_API_KEY = 'direct-key';
    expect(isClaudeConfigured()).toBe(true);
    const client = createClaudeClient();
    expect(client.apiKey).toBe('direct-key');
  });

  it('uses the gateway with the env key when the flag is set', () => {
    process.env.CLAUDE_VIA_AI_GATEWAY = '1';
    process.env.AI_GATEWAY_API_KEY = 'gw-key';
    process.env.ANTHROPIC_AUTH_TOKEN = 'session-token';
    expect(claudeRoute()).toBe('gateway');
    const client = createClaudeClient({ timeout: 1000 });
    expect(client.baseURL).toBe(AI_GATEWAY_BASE_URL);
    expect(client.apiKey).toBe('gw-key');
    expect(client.authToken).toBeNull();
    expect(client.timeout).toBe(1000);
    expect(describeClaudeRoute()).toContain('key from env');
    expect(describeClaudeRoute()).not.toContain('gw-key');
  });

  it('accepts the older VERCEL_AI_GATEWAY_KEY name', () => {
    process.env.CLAUDE_VIA_AI_GATEWAY = 'true';
    process.env.VERCEL_AI_GATEWAY_KEY = 'old-name';
    expect(createClaudeClient().apiKey).toBe('old-name');
  });

  it('runs with no key at all when the gateway key is a network secret', () => {
    process.env.CLAUDE_VIA_AI_GATEWAY = '1';
    expect(isClaudeConfigured()).toBe(true);
    const client = createClaudeClient();
    expect(client.baseURL).toBe(AI_GATEWAY_BASE_URL);
    expect(client.apiKey).toBe('held-as-network-secret');
    expect(describeClaudeRoute()).toContain('network secret');
  });

  it('ignores the Anthropic key on the gateway route', () => {
    process.env.CLAUDE_VIA_AI_GATEWAY = '1';
    process.env.ANTHROPIC_API_KEY = 'direct-key';
    expect(createClaudeClient().apiKey).not.toBe('direct-key');
  });
});
