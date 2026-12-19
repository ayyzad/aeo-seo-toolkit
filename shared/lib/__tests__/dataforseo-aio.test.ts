import { describe, expect, it } from 'vitest';
import { parseAiOverviewItems, resolveAiOverviewLinks } from '../dataforseo.js';
import { resolveGoogleGoto } from '../google-goto.js';

describe('parseAiOverviewItems', () => {
  it('returns present:false when Google served no overview', () => {
    expect(parseAiOverviewItems([{ type: 'organic', url: 'https://example.com' }], 0.002)).toEqual({
      present: false,
      markdown: '',
      references: [],
      asynchronous: false,
      cost: 0.002,
    });
    expect(parseAiOverviewItems(undefined).present).toBe(false);
  });

  it('collects parent and nested references, de-duplicated by URL', () => {
    const out = parseAiOverviewItems(
      [
        {
          type: 'ai_overview',
          asynchronous_ai_overview: true,
          markdown: 'Steamwell is popular. Brewline makes compact machines.',
          references: [
            { url: 'https://steamwell.example/a', domain: 'www.steamwell.example', title: 'Steamwell' },
            { url: 'https://brewline.example/pricing', domain: 'brewline.example', title: 'Brewline' },
          ],
          items: [
            {
              text: 'ignored when markdown is present',
              references: [
                { url: 'https://steamwell.example/a', domain: 'steamwell.example', title: 'Steamwell dup' },
                { url: 'https://www.brewreview.example/x', title: 'Brew Review' },
              ],
            },
          ],
        },
      ],
      0.0055,
    );
    expect(out.present).toBe(true);
    expect(out.asynchronous).toBe(true);
    expect(out.markdown).toContain('Brewline');
    expect(out.references.map((r) => r.domain)).toEqual(['steamwell.example', 'brewline.example', 'brewreview.example']);
    expect(out.cost).toBe(0.0055);
  });

  it('falls back to concatenated item text when markdown is missing', () => {
    const out = parseAiOverviewItems([
      {
        type: 'ai_overview',
        items: [{ text: 'First sentence.' }, { text: 'Second sentence.' }],
      },
    ]);
    expect(out.present).toBe(true);
    expect(out.markdown).toBe('First sentence.\n\nSecond sentence.');
  });
});

describe('Google goto links', () => {
  const goto = (token: string) => `https://google.com/goto?url=${token}`;
  /** google.com/goto → 302 to the page, the way Google answers a GET. */
  const fakeFetch = (pages: Record<string, string>) =>
    (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      expect(url.hostname).toBe('www.google.com');
      const location = pages[url.searchParams.get('url') ?? ''];
      return new Response(null, location ? { status: 302, headers: { location } } : { status: 200 });
    }) as typeof fetch;

  const overview = () =>
    parseAiOverviewItems([
      {
        type: 'ai_overview',
        markdown: `Brewline ships beans weekly.[[1]](${goto('OURS')})[[2]](${goto('LOST')})`,
        references: [
          { url: goto('OURS'), domain: 'google.com', source: 'Brewline', title: 'Brewline subscriptions' },
          { url: goto('OURS2'), domain: 'google.com', source: 'Brewline', title: 'Brewline subscriptions' },
          { url: goto('LOST'), domain: 'google.com', source: 'finder.com', title: 'Apps Like Fetch - Finder' },
          { url: goto('LOST2'), domain: 'google.com', source: 'NerdWallet', title: 'Cash-Back Apps' },
        ],
      },
    ]);

  it('never reports google.com as the source', () => {
    expect(overview().references.map((r) => r.domain)).toEqual(['', '', 'finder.com', '']);
  });

  it('swaps in the real page, in the references and in the text', async () => {
    const page = 'https://www.brewline.example/subscriptions';
    const out = await resolveAiOverviewLinks(overview(), fakeFetch({ OURS: page, OURS2: page }));
    expect(out.references.map((r) => [r.url, r.domain])).toEqual([
      [page, 'brewline.example'],
      [goto('LOST'), 'finder.com'],
      [goto('LOST2'), ''],
    ]);
    expect(out.markdown).toBe(`Brewline ships beans weekly.[[1]](${page})[[2]](${goto('LOST')})`);
  });

  it('treats a consent or blocked page as unresolved', async () => {
    const pages = { A: 'https://consent.google.com/m?continue=x', B: 'https://www.google.com/sorry/index' };
    expect(await resolveGoogleGoto(goto('A'), fakeFetch(pages))).toBeNull();
    expect(await resolveGoogleGoto(goto('B'), fakeFetch(pages))).toBeNull();
  });
});
