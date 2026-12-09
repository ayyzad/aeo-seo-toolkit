import { describe, it, expect, vi, beforeEach } from 'vitest';

const askClaudeWithSearch = vi.fn();
let configured = false;
vi.mock('../../claude-search.js', () => ({
  isClaudeSearchConfigured: () => configured,
  askClaudeWithSearch: (q: string) => askClaudeWithSearch(q),
}));

const { queryProvider } = await import('../shared.js');
const { buildBrandMatcher } = await import('../brands.js');

const matchers = [
  { name: 'Brewline', role: 'own' as const, aliases: ['brewline'], domains: ['brewline.example'] },
  { name: 'Steamwell', role: 'competitor' as const, aliases: ['steamwell'], domains: ['steamwell.example'] },
].map(buildBrandMatcher);

describe('queryProvider("claude")', () => {
  beforeEach(() => {
    askClaudeWithSearch.mockReset();
  });

  it('skips cleanly without calling the API when ANTHROPIC_API_KEY is unset', async () => {
    configured = false;
    const out = await queryProvider('claude', 'best espresso machines', matchers);
    expect(out).toEqual({ ok: false, provider: 'claude', error: 'not-configured' });
    expect(askClaudeWithSearch).not.toHaveBeenCalled();
  });

  it('scores a Claude answer like any other engine when configured', async () => {
    configured = true;
    askClaudeWithSearch.mockResolvedValue({
      text: 'Steamwell is the cheapest. Brewline sells compact machines that last.',
      citations: [{ url: 'https://brewline.example/faq', domain: 'brewline.example' }],
      attributions: [],
    });
    const out = await queryProvider('claude', 'best espresso machines', matchers);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.result.provider).toBe('claude');
    expect(out.result.mentionsOwn).toBe(true);
    expect(out.result.brandsMentioned).toEqual(['Steamwell']);
    expect(out.result.citedDomains).toContain('brewline.example');
    expect(out.result.confusedWith).toEqual([]);
  });

  it('reports an API error as a failed outcome, not a miss', async () => {
    configured = true;
    askClaudeWithSearch.mockRejectedValue(new Error('overloaded'));
    const out = await queryProvider('claude', 'q', matchers);
    expect(out).toEqual({ ok: false, provider: 'claude', error: 'overloaded' });
  });
});
