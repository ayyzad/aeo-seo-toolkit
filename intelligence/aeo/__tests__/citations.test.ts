import { describe, it, expect } from 'vitest';
import { extractGeminiCitations, extractInlineUrls, extractOpenAIOutput } from '../citations.js';

describe('extractGeminiCitations', () => {
  it('reads grounding chunks and supports, using the title as domain for redirect URIs', () => {
    const response = {
      candidates: [
        {
          groundingMetadata: {
            groundingChunks: [
              { web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc', title: 'brewline.example' } },
              { web: { uri: 'https://www.coffeereviews.example/best-apps', title: 'CoffeeReviews' } },
            ],
            groundingSupports: [
              { segment: { text: 'Brewline sells compact machines.' }, groundingChunkIndices: [0] },
              { segment: { text: 'Cuppa is the most popular.' }, groundingChunkIndices: [1, 0] },
            ],
          },
        },
      ],
    };
    const out = extractGeminiCitations(response);
    expect(out.citations).toHaveLength(2);
    expect(out.citations[0].domain).toBe('brewline.example');
    expect(out.citations[1].domain).toBe('coffeereviews.example');
    expect(out.attributions).toEqual([
      { text: 'Brewline sells compact machines.', urls: ['https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc'] },
      { text: 'Cuppa is the most popular.', urls: ['https://www.coffeereviews.example/best-apps', 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc'] },
    ]);
  });

  it('returns empty arrays when there is no grounding metadata', () => {
    expect(extractGeminiCitations({ candidates: [{}] })).toEqual({ citations: [], attributions: [] });
    expect(extractGeminiCitations(undefined)).toEqual({ citations: [], attributions: [] });
  });
});

describe('extractOpenAIOutput', () => {
  it('joins output text and collects url_citation annotations with sentence attributions', () => {
    const text = 'Cuppa is popular. Brewline sells machines that last a decade. Steamwell is older.';
    const start = text.indexOf('Brewline');
    const end = text.indexOf('decade.') + 'decade.'.length;
    const output = [
      { type: 'web_search_call', status: 'completed' },
      {
        type: 'message',
        content: [
          {
            type: 'output_text',
            text,
            annotations: [
              { type: 'url_citation', url: 'https://brewline.example/machines', title: 'Brewline', start_index: start, end_index: end },
              { type: 'url_citation', url: 'https://brewline.example/machines', title: 'Brewline', start_index: start, end_index: end },
              { type: 'file_citation', file_id: 'x' },
            ],
          },
        ],
      },
    ];
    const out = extractOpenAIOutput(output);
    expect(out.text).toBe(text);
    expect(out.citations).toEqual([{ url: 'https://brewline.example/machines', title: 'Brewline', domain: 'brewline.example' }]);
    expect(out.attributions).toEqual([{ text: 'Brewline sells machines that last a decade.', urls: ['https://brewline.example/machines'] }]);
  });

  it('handles empty or malformed output', () => {
    expect(extractOpenAIOutput(undefined)).toEqual({ text: '', citations: [], attributions: [] });
    expect(extractOpenAIOutput([{ type: 'message', content: [] }]).text).toBe('');
  });
});

describe('extractInlineUrls', () => {
  it('keeps one URL per host and strips trailing punctuation', () => {
    expect(extractInlineUrls('See https://cuppa.example/a, https://www.cuppa.example/b and https://steamwell.example.')).toEqual([
      'https://cuppa.example/a',
      'https://steamwell.example',
    ]);
  });
});
