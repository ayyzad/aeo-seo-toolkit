import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENV_REQUIREMENTS } from '../config.js';
import { runProbes } from '../doctor-probes.js';

vi.mock('../doctor-probes.js', async (original) => ({
  ...(await original<typeof import('../doctor-probes.js')>()),
  runProbes: vi.fn(async () => []),
}));

const argv = process.argv;
afterEach(() => {
  process.argv = argv;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

/** Runs the doctor script with probes mocked; returns the keys it let them use. */
async function probedKeys(...flags: string[]): Promise<ReadonlySet<string>> {
  // Env files load from the working directory: point it away from a developer's real .env.
  vi.spyOn(process, 'cwd').mockReturnValue('/nonexistent');
  for (const r of ENV_REQUIREMENTS) vi.stubEnv(r.key, '');
  for (const k of ['SERPER_API_KEY', 'APIFY_TOKEN', 'ANTHROPIC_API_KEY']) vi.stubEnv(k, 'test');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  vi.mocked(runProbes).mockClear();
  process.argv = ['node', 'doctor.ts', ...flags];
  await import('../doctor.js');
  await vi.waitFor(() => expect(exit).toHaveBeenCalled());
  return vi.mocked(runProbes).mock.calls[0][0]!.keys!;
}

describe('doctor --domain', () => {
  it('keeps a blog key (Serper, a paid search) away from the probes under --domain intelligence', async () => {
    expect([...(await probedKeys('--domain', 'intelligence'))].sort()).toEqual(['ANTHROPIC_API_KEY', 'APIFY_TOKEN']);
  });
  it('probes every key that is set without --domain', async () => {
    expect([...(await probedKeys())].sort()).toEqual(['ANTHROPIC_API_KEY', 'APIFY_TOKEN', 'SERPER_API_KEY']);
  });
});
