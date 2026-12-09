import { describe, expect, it } from 'vitest';
import { parseAiOverviewItems } from '../dataforseo.js';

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
