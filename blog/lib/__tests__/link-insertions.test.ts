import { describe, expect, it } from 'vitest';
import { linkAnchorInMarkdown, markdownHasLink, proseOnly } from '../link-insertions.js';

describe('linkAnchorInMarkdown', () => {
  const md = [
    '## Grind size for small batches',
    '',
    'We test grind size across 300 machines, and [grind size](/blog/old) is where most brewers start.',
    '',
    'Water hardness testing tells you when to descale.',
  ].join('\n');

  it('wraps the phrase where it is prose, keeping its casing, and changes nothing else', () => {
    const out = linkAnchorInMarkdown(md, 'water hardness testing', '/blog/monitoring')!;
    expect(out).toContain('[Water hardness testing](/blog/monitoring) tells you');
    expect(proseOnly(out)).toBe(proseOnly(md));
  });

  it('never links inside a heading or an existing link', () => {
    const out = linkAnchorInMarkdown(md, 'grind size', '/blog/new')!;
    expect(out.split('\n')[0]).toBe('## Grind size for small batches');
    expect(out).toContain('We test [grind size](/blog/new) across');
    expect(out).toContain('[grind size](/blog/old)');
  });

  it('does not match inside a longer word', () => {
    expect(linkAnchorInMarkdown('Repricing tools are common.', 'pricing', '/x')).toBeNull();
  });

  it('skips fenced code', () => {
    expect(linkAnchorInMarkdown('```\ncold brew\n```', 'cold brew', '/x')).toBeNull();
  });

  it('returns null when the phrase is absent', () => {
    expect(linkAnchorInMarkdown(md, 'milk frothing', '/x')).toBeNull();
  });
});

describe('markdownHasLink', () => {
  it('matches links, not images', () => {
    expect(markdownHasLink('see [this](/blog/a)', '/blog/a')).toBe(true);
    expect(markdownHasLink('![chart](/blog/a)', '/blog/a')).toBe(false);
  });
});

describe('proseOnly', () => {
  it('treats a sentence and the same sentence with a citation link as equal', () => {
    expect(proseOnly('Prices rose 4% in 2025.')).toBe(proseOnly('Prices [rose 4%](https://example.com) in 2025.'));
    expect(proseOnly('Prices rose 4% in 2025.')).not.toBe(proseOnly('Prices [climbed 4%](https://example.com) in 2025.'));
  });
});
