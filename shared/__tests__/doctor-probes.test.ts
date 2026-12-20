import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENV_REQUIREMENTS, optional } from '../config.js';
import { isKeyRequired, missingRequiredKeys, runProbes } from '../doctor-probes.js';

// No test here may reach the network: Google is off and every fetch is recorded.
vi.mock('../lib/google-auth.js', async (original) => ({
  ...(await original<typeof import('../lib/google-auth.js')>()),
  hasGoogleCredentials: () => false,
}));

// Load a local .env now, so the stubs below win over it.
optional('PATH', '');

const calls: Array<{ url: string; auth: string | null }> = [];

beforeEach(() => {
  calls.length = 0;
  for (const r of ENV_REQUIREMENTS) vi.stubEnv(r.key, '');
  vi.stubEnv('ENGINE_ANTHROPIC_API_KEY', '');
  vi.stubGlobal('fetch', async (input: any, init?: any) => {
    const req = input instanceof Request ? input : null;
    const headers = new Headers(init?.headers ?? req?.headers);
    calls.push({ url: String(req?.url ?? input), auth: headers.get('authorization') });
    return Response.json({ input_tokens: 1, data: [] });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const byName = async (opts: Parameters<typeof runProbes>[0]) =>
  Object.fromEntries((await runProbes(opts)).map((r) => [r.name, r]));

describe('runProbes', () => {
  it('skips a service whose key the caller did not check, even when the key is set', async () => {
    vi.stubEnv('FIRECRAWL_API_KEY', 'test');
    const r = await byName({ keys: new Set(['APIFY_TOKEN_NOT_SET']) });
    expect(r.firecrawl.status).toBe('skip');
    expect(calls).toEqual([]);
  });

  it('reads the environment when no keys are passed; Serper and Exa are gone (Firecrawl covers both)', async () => {
    vi.stubEnv('FIRECRAWL_API_KEY', 'test');
    const r = await byName({ free: true });
    expect(r.firecrawl.status).toBe('ok');
    expect(r.serper).toBeUndefined();
    expect(calls.map((c) => c.url)).toEqual(['https://api.firecrawl.dev/v2/team/credit-usage']);
    expect(ENV_REQUIREMENTS.some((e) => e.key === 'SERPER_API_KEY' || e.key === 'EXA_API_KEY')).toBe(false);
  });

  it('probes Claude through AI Gateway with no Anthropic key', async () => {
    vi.stubEnv('CLAUDE_VIA_AI_GATEWAY', '1');
    const r = await byName({ keys: new Set() });
    expect(r.anthropic).toMatchObject({ status: 'ok' });
    expect(r.anthropic.detail).toContain('AI Gateway');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('https://ai-gateway.vercel.sh/v1/messages/count_tokens');
  });

  it('skips the app connectors and the database cleanly with no keys: a website with no app is a normal setup', async () => {
    const r = await byName({});
    expect(r['app-store']).toMatchObject({ status: 'skip' });
    expect(r.singular).toMatchObject({ status: 'skip' });
    expect(r.database).toMatchObject({ status: 'skip' });
    expect(Object.values(r).some((p) => p.status === 'fail')).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe('required keys', () => {
  it('needs Claude and the database; App Store and Singular keys are never required', () => {
    const missing = missingRequiredKeys().map((r) => r.key);
    expect(missing).toEqual(expect.arrayContaining(['ANTHROPIC_API_KEY', 'DATABASE_URL']));
    expect(missing.some((k) => k.startsWith('ASC_') || k.startsWith('SINGULAR_'))).toBe(false);
  });

  it('drops only the Anthropic key when Claude goes through AI Gateway', () => {
    const direct = missingRequiredKeys().map((r) => r.key);
    vi.stubEnv('CLAUDE_VIA_AI_GATEWAY', '1');
    expect(missingRequiredKeys().map((r) => r.key)).toEqual(direct.filter((k) => k !== 'ANTHROPIC_API_KEY'));
    expect(ENV_REQUIREMENTS.filter((r) => !r.required).some(isKeyRequired)).toBe(false);
  });
});
