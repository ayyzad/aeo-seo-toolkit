import { describe, it, expect } from 'vitest';
import { summarizeIsAgentic, renderSiteRecsMarkdown } from '../site-recs-lib.js';

describe('summarizeIsAgentic', () => {
  it('reads score and failures from a couple of payload shapes', () => {
    const a = summarizeIsAgentic({
      score: 72.4,
      failures: [{ title: 'llms.txt', fix: 'Add /llms.txt' }],
    });
    expect(a.score).toBe(72.4);
    expect(a.failures[0].title).toBe('llms.txt');

    const b = summarizeIsAgentic({ overall_score: 50, failed: [{ name: '404s', evidence: 'SPA 200' }] });
    expect(b.score).toBe(50);
    expect(b.failures[0].title).toBe('404s');
  });
});

describe('renderSiteRecsMarkdown', () => {
  it('marks missing artifacts and prints the domain score', () => {
    const md = renderSiteRecsMarkdown({
      site: 'example-site',
      domain: 'brewline.example',
      generatedAt: '2026-08-28T00:00:00Z',
      artifacts: [{ kind: 'engagement', path: null, label: 'Engagement' }],
      agentic: { score: 61, failures: [{ title: 'Agent 404s', fix: 'Return 404' }], rawOk: true },
    });
    expect(md).toMatch(/missing/);
    expect(md).toMatch(/61/);
    expect(md).toMatch(/Agent 404s/);
    expect(md).toMatch(/indexation `--agent-check`/);
  });
});
