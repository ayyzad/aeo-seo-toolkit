import { describe, it, expect } from 'vitest';
import { markdownToPortableText } from '../markdown-to-portable-text.js';
import { portableTextToMarkdown } from '../portable-text-to-markdown.js';

describe('markdownToPortableText (forward)', () => {
  it('converts a heading to a styled block', () => {
    const blocks = markdownToPortableText('## Getting Started');
    const heading = blocks.find((b: any) => b.style === 'h2');
    expect(heading).toBeTruthy();
    expect(heading.children.map((c: any) => c.text).join('')).toBe('Getting Started');
  });

  it('marks bold and italic spans', () => {
    const blocks = markdownToPortableText('This is **bold** and *italic* text.');
    const spans = blocks.flatMap((b: any) => b.children || []);
    expect(spans.some((s: any) => (s.marks || []).includes('strong'))).toBe(true);
    expect(spans.some((s: any) => (s.marks || []).includes('em'))).toBe(true);
  });

  it('captures a link as a markDef the span references', () => {
    const blocks = markdownToPortableText('Read [our guide](https://example.com/page) now.');
    const block = blocks.find((b: any) => (b.markDefs || []).length > 0);
    expect(block).toBeTruthy();
    const def = block.markDefs.find((d: any) => d._type === 'link');
    expect(def.href).toContain('example.com/page');
    // the anchor span references the def by key
    const anchor = block.children.find((c: any) => (c.marks || []).includes(def._key));
    expect(anchor.text).toBe('our guide');
  });

  it('converts bullet list items to listItem blocks', () => {
    const blocks = markdownToPortableText('- First item\n- Second item');
    const bullets = blocks.filter((b: any) => b.listItem === 'bullet');
    expect(bullets).toHaveLength(2);
    expect(bullets.map((b: any) => b.children.map((c: any) => c.text).join(''))).toEqual([
      'First item',
      'Second item',
    ]);
  });

  it('every block gets a _key', () => {
    const blocks = markdownToPortableText('# Title\n\nA paragraph.\n\n- item');
    expect(blocks.every((b: any) => typeof b._key === 'string' && b._key.length > 0)).toBe(true);
  });

  it('inserts an inline image ref after the matching heading', () => {
    const blocks = markdownToPortableText('## The Data Economy\n\nBody text.', [
      { assetId: 'image-abc123', alt: 'a chart', afterHeading: 'The Data Economy' },
    ]);
    const headingIdx = blocks.findIndex((b: any) => b.style === 'h2');
    expect(blocks[headingIdx + 1]._type).toBe('image');
    expect(blocks[headingIdx + 1].asset._ref).toBe('image-abc123');
    expect(blocks[headingIdx + 1].alt).toBe('a chart');
  });
});

describe('portableTextToMarkdown (reverse)', () => {
  it('renders headings with the right hash depth', () => {
    const md = portableTextToMarkdown([
      { _type: 'block', style: 'h3', children: [{ _type: 'span', text: 'Sub', marks: [] }] } as any,
    ]);
    expect(md).toBe('### Sub');
  });

  it('renders strong/em/link marks', () => {
    const md = portableTextToMarkdown([
      {
        _type: 'block',
        style: 'normal',
        markDefs: [{ _key: 'l1', _type: 'link', href: 'https://example.com' }],
        children: [
          { _type: 'span', text: 'a ', marks: [] },
          { _type: 'span', text: 'bold', marks: ['strong'] },
          { _type: 'span', text: ' and ', marks: [] },
          { _type: 'span', text: 'link', marks: ['l1'] },
        ],
      } as any,
    ]);
    expect(md).toBe('a **bold** and [link](https://example.com)');
  });

  it('renders a table with a header separator row', () => {
    const md = portableTextToMarkdown([
      {
        _type: 'table',
        rows: [
          { _type: 'tableRow', cells: ['Machine', 'Pressure'] },
          { _type: 'tableRow', cells: ['Brewline One', '9 bar'] },
        ],
      } as any,
    ]);
    expect(md).toContain('| Machine | Pressure |');
    expect(md).toContain('| --- | --- |');
    expect(md).toContain('| Brewline One | 9 bar |');
  });

  it('renders an image ref with alt and caption', () => {
    const md = portableTextToMarkdown([
      { _type: 'image', asset: { _ref: 'image-xyz' }, alt: 'cover', caption: 'a caption' } as any,
    ]);
    expect(md).toContain('![cover](image-xyz)');
    expect(md).toContain('*a caption*');
  });
});

describe('round trip (markdown → PT → markdown)', () => {
  it('preserves headings, emphasis, links, and lists', () => {
    const input = [
      '## Getting Started',
      '',
      'This is **bold** and *italic* text with a [link](https://example.com/page).',
      '',
      '- First item',
      '- Second item',
    ].join('\n');

    const out = portableTextToMarkdown(markdownToPortableText(input));

    expect(out).toContain('## Getting Started');
    expect(out).toContain('**bold**');
    expect(out).toContain('*italic*');
    expect(out).toContain('[link](https://example.com/page)');
    expect(out).toContain('- First item');
    expect(out).toContain('- Second item');
  });
});

describe('round-trip additions', () => {
  it('drops markdown images that are not Sanity assets and references real ones', async () => {
    const { markdownToPortableText } = await import('../markdown-to-portable-text.js');
    const blocks = markdownToPortableText('Intro\n\n![ext](https://example.com/x.png)\n\n![asset](image-abc123-800x600-png)\n\nOutro') as any[];
    const images = blocks.filter((b) => b._type === 'image');
    expect(images).toHaveLength(1);
    expect(images[0].asset).toEqual({ _type: 'reference', _ref: 'image-abc123-800x600-png' });
    expect(images[0]._sanityAsset).toBeUndefined();
  });

  it('serialises code, strike-through, blockquote and code blocks', async () => {
    const { portableTextToMarkdown } = await import('../portable-text-to-markdown.js');
    const md = portableTextToMarkdown([
      { _type: 'block', style: 'normal', markDefs: [], children: [{ _type: 'span', text: 'run ', marks: [] }, { _type: 'span', text: 'npm test', marks: ['code'] }, { _type: 'span', text: ' now', marks: ['strike-through'] }] },
      { _type: 'block', style: 'blockquote', markDefs: [], children: [{ _type: 'span', text: 'quoted', marks: [] }] },
      { _type: 'codeBlock', language: 'ts', code: 'const x = 1;' },
    ] as any);
    expect(md).toContain('run `npm test`~~ now~~');
    expect(md).toContain('> quoted');
    expect(md).toContain('```ts\nconst x = 1;\n```');
  });
});

describe('fenced code', () => {
  it('converts a fenced block to the shared codeBlock object with its language', () => {
    const blocks = markdownToPortableText('Intro\n\n```bash\nnpx brewline-cli --setup\n```\n\nAfter');
    const code = blocks.find((b: any) => b._type === 'codeBlock');
    expect(code).toMatchObject({ language: 'bash', code: 'npx brewline-cli --setup' });
    expect(typeof code._key).toBe('string');
    expect(blocks.map((b: any) => b._type)).toEqual(['block', 'codeBlock', 'block']);
  });

  it('keeps a fence without a language and preserves inner newlines', () => {
    const blocks = markdownToPortableText('```\nline one\nline two\n```');
    const code = blocks.find((b: any) => b._type === 'codeBlock');
    expect(code.code).toBe('line one\nline two');
    expect(code.language).toBeUndefined();
  });

  it('round-trips through markdown', async () => {
    const { portableTextToMarkdown } = await import('../portable-text-to-markdown.js');
    const md = portableTextToMarkdown(markdownToPortableText('```ts\nconst x = 1;\n```') as any);
    expect(md).toContain('```ts\nconst x = 1;\n```');
  });
});
