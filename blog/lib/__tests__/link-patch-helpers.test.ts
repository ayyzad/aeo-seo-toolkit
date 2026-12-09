import { describe, it, expect } from 'vitest';
import { bodyHasLink, linkAnchorInMarkdown, markdownToPlain } from '../link-patch-helpers.js';

describe('markdownToPlain', () => {
  it('keeps prose, headings and list items; drops code, images, tables and link syntax', () => {
    const md = [
      '## Dialing in',
      '',
      'Grind **finer** until a [shot](/blog/shot-time) takes `25 s`.',
      '',
      '![chart](image-abc-1x1-png)',
      '',
      '| Machine | Bar |',
      '| --- | --- |',
      '| One | 9 |',
      '',
      '```bash',
      'brewline --profile classic',
      '```',
      '',
      '- Tamp level',
      '1. Pre-wet the puck',
    ].join('\n');
    expect(markdownToPlain(md)).toBe(
      'Dialing in\n\nGrind finer until a shot takes 25 s.\n\nTamp level\nPre-wet the puck',
    );
  });
});

describe('bodyHasLink', () => {
  it('matches a link by href, ignoring a trailing slash, and not images or other hrefs', () => {
    const md = 'See [guide](/blog/dial-in/) and ![x](/blog/img-link).';
    expect(bodyHasLink(md, '/blog/dial-in')).toBe(true);
    expect(bodyHasLink(md, '/blog/img-link')).toBe(false);
    expect(bodyHasLink(md, '/blog/other')).toBe(false);
  });
});

describe('linkAnchorInMarkdown', () => {
  it('wraps a mid-sentence anchor in a link and leaves the rest untouched', () => {
    const r = linkAnchorInMarkdown('Learn to dial in espresso today.\n', 'dial in espresso', '/blog/dial-in');
    expect(r.linked).toBe(true);
    expect(r.body).toBe('Learn to [dial in espresso](/blog/dial-in) today.\n');
  });

  it('returns the body unchanged when the anchor is absent', () => {
    const md = 'nothing to see here\n';
    expect(linkAnchorInMarkdown(md, 'missing phrase', '/x')).toEqual({ body: md, linked: false });
    expect(linkAnchorInMarkdown(md, '', '/x')).toEqual({ body: md, linked: false });
  });

  it('skips heading lines', () => {
    const md = '## The Data Economy\n';
    expect(linkAnchorInMarkdown(md, 'Data Economy', '/x').linked).toBe(false);
  });

  it('skips fenced code, tables, existing links, inline code and bare URLs', () => {
    const md = [
      '```md',
      'pressure profile here',
      '```',
      '| pressure profile | x |',
      'An [existing pressure profile](/prev) link.',
      'Inline `pressure profile` code.',
      'Visit https://brewline.example/pressure-profile now.',
      '![pressure profile](image-1)',
    ].join('\n');
    expect(linkAnchorInMarkdown(md, 'pressure profile', '/new')).toEqual({ body: md, linked: false });
  });

  it('links plain text on the same line as an existing link', () => {
    const r = linkAnchorInMarkdown('A [first](/a) and a plain anchor text here.', 'plain anchor text', '/new');
    expect(r.body).toBe('A [first](/a) and a [plain anchor text](/new) here.');
  });

  it('preserves images and other blocks', () => {
    const md = '![cover](image-abc)\n\nscan your beans to earn\n';
    const r = linkAnchorInMarkdown(md, 'scan your beans', '/blog/beans');
    expect(r.body).toBe('![cover](image-abc)\n\n[scan your beans](/blog/beans) to earn\n');
  });
});

describe('tolerant anchor matching', () => {
  it('matches case-insensitively and keeps the body casing as the link text', () => {
    const r = linkAnchorInMarkdown('Espresso Machine Reviews pay off', 'espresso machine reviews', '/blog/x');
    expect(r.body).toBe('[Espresso Machine Reviews](/blog/x) pay off');
  });

  it('treats straight and curly apostrophes as equivalent', () => {
    const r = linkAnchorInMarkdown('Steamwell’s wand is popular', "Steamwell's wand", '/blog/x');
    expect(r.body).toBe('[Steamwell’s wand](/blog/x) is popular');
  });

  it('collapses whitespace differences and ignores trailing punctuation on the anchor', () => {
    const r = linkAnchorInMarkdown('the best pump  machines around', 'pump machines.', '/blog/x');
    expect(r.body).toBe('the best [pump  machines](/blog/x) around');
  });

  it('escapes regex metacharacters in the anchor', () => {
    const r = linkAnchorInMarkdown('top machines (2026) ranked', 'machines (2026)', '/blog/x');
    expect(r.body).toBe('top [machines (2026)](/blog/x) ranked');
  });

  it('prefers an exact match in a later line over a tolerant match in an earlier one', () => {
    const r = linkAnchorInMarkdown('Pressure Profiling is great\n\nlearn pressure profiling today', 'pressure profiling', '/blog/x');
    expect(r.body).toBe('Pressure Profiling is great\n\nlearn [pressure profiling](/blog/x) today');
  });
});

describe('anchorCandidates', () => {
  it('offers the longest real phrases from the target title first', async () => {
    const { anchorCandidates } = await import('../link-patch-helpers.js');
    const c = anchorCandidates('Turn Grinder Clutter Into Espresso');
    expect(c[0]).toBe('turn grinder clutter into espresso');
    expect(c).toContain('grinder clutter');
  });

  it('never starts or ends a candidate on filler', async () => {
    const { anchorCandidates } = await import('../link-patch-helpers.js');
    const stop = new Set(['the', 'a', 'an', 'and', 'or', 'for', 'to', 'of', 'in', 'on', 'with', 'your', 'you', 'is', 'are', 'best', 'top', 'how', 'what', 'why', 'guide', 'complete', '2026']);
    for (const cand of anchorCandidates('The Best Guide to Espresso Machine Descaling for 2026')) {
      const w = cand.split(' ');
      expect(stop.has(w[0])).toBe(false);
      expect(stop.has(w[w.length - 1])).toBe(false);
    }
  });

  it('drops punctuation and returns nothing for an all-filler title', async () => {
    const { anchorCandidates } = await import('../link-patch-helpers.js');
    expect(anchorCandidates('Espresso Descaling: The Complete 2026 Guide')).toContain('espresso descaling');
    expect(anchorCandidates('The Best Guide')).toEqual([]);
  });

  it('rejects anchors that lead with a preposition', async () => {
    const { anchorCandidates } = await import('../link-patch-helpers.js');
    const c = anchorCandidates('Turn Grinder Clutter Into Espresso');
    expect(c).not.toContain('into espresso');
    expect(c).toContain('grinder clutter');
  });
});
