import { describe, it, expect } from 'vitest';
import { validateInternalLinks, validateInternalLinksMarkdown } from '../validate-internal-links.js';

const KNOWN = [
  'espresso-machines-what-reviews-dont-tell-you',
  'why-espresso-pressure-matters-and-whats-replacing-bar-ratings',
  'espresso-machines-that-work-without-a-grinder-2026',
  'best-steamwell-alternatives-compact-espresso-machines',
];

function block(href: string, key = 'lk1') {
  return {
    _type: 'block',
    markDefs: [{ _type: 'link', _key: key, href }],
    children: [
      { _type: 'span', text: 'before ', marks: [] },
      { _type: 'span', text: 'anchor', marks: [key] },
    ],
  };
}

describe('validateInternalLinks', () => {
  it('leaves exact-match blog links untouched', () => {
    const body = [block('/blog/best-steamwell-alternatives-compact-espresso-machines')];
    const r = validateInternalLinks(body, KNOWN);
    expect(r.fixed).toEqual([]);
    expect(r.stripped).toEqual([]);
    expect(r.body).toEqual(body);
  });

  it('fixes the apostrophe class via hyphen-stripped match', () => {
    const body = [block('/blog/espresso-machines-what-reviews-don-t-tell-you')];
    const r = validateInternalLinks(body, KNOWN);
    expect(r.fixed).toEqual([
      { from: 'espresso-machines-what-reviews-don-t-tell-you', to: 'espresso-machines-what-reviews-dont-tell-you' },
    ]);
    expect((r.body[0].markDefs![0] as any).href).toBe('/blog/espresso-machines-what-reviews-dont-tell-you');
    // Anchor span keeps its mark — the link survives, corrected.
    expect(r.body[0].children![1].marks).toEqual(['lk1']);
  });

  it('strips links to slugs that resolve to nothing, keeping the text', () => {
    const body = [block('/blog/espresso-machines-that-work-without-a-grinder-2025')];
    const r = validateInternalLinks(body, KNOWN);
    expect(r.stripped).toEqual(['espresso-machines-that-work-without-a-grinder-2025']);
    expect(r.body[0].markDefs).toEqual([]);
    expect(r.body[0].children![1].marks).toEqual([]);
    expect((r.body[0].children![1] as any).text).toBe('anchor');
  });

  it('normalizes absolute same-site URLs and ignores external ones', () => {
    const same = block('https://brewline.example/blog/what-reviews-don-t-tell-you', 'a');
    // Known set lacks that slug entirely — but include a same-normalized real one.
    const r = validateInternalLinks([same], ['what-reviews-dont-tell-you'], {
      siteDomain: 'brewline.example',
    });
    expect(r.fixed).toEqual([{ from: 'what-reviews-don-t-tell-you', to: 'what-reviews-dont-tell-you' }]);

    const ext = block('https://example.com/blog/whatever', 'b');
    const r2 = validateInternalLinks([ext], KNOWN, { siteDomain: 'brewline.example' });
    expect(r2.fixed).toEqual([]);
    expect(r2.stripped).toEqual([]);
    expect(r2.body).toEqual([ext]);
  });

  it('passes non-blog internal links (e.g. /token) through untouched', () => {
    const body = [block('/token')];
    const r = validateInternalLinks(body, KNOWN);
    expect(r.body).toEqual(body);
    expect(r.fixed).toEqual([]);
    expect(r.stripped).toEqual([]);
  });

  it('strips rather than guessing when a normalized form is ambiguous', () => {
    const known = ['apps-dont-pay', 'apps-don-t-pay']; // both real, same normalized form
    const body = [block('/blog/apps-do-nt-pay')];
    const r = validateInternalLinks(body, known);
    expect(r.fixed).toEqual([]);
    expect(r.stripped).toEqual(['apps-do-nt-pay']);
  });

  it('repairs paren-wrapped hrefs from malformed markdown, keeping the link', () => {
    // `[anchor]((/blog/x))` parses into an href of literally "(/blog/x)"
    const body = [block('(/blog/best-steamwell-alternatives-compact-espresso-machines)')];
    const r = validateInternalLinks(body, KNOWN);
    expect(r.fixed).toEqual([
      {
        from: '(/blog/best-steamwell-alternatives-compact-espresso-machines)',
        to: '/blog/best-steamwell-alternatives-compact-espresso-machines',
      },
    ]);
    expect((r.body[0].markDefs![0] as any).href).toBe('/blog/best-steamwell-alternatives-compact-espresso-machines');
    expect(r.body[0].children![1].marks).toEqual(['lk1']);
  });

  it('cleans wrappers before slug matching, so a wrapped mangled slug still auto-corrects', () => {
    const body = [block('(/blog/espresso-machines-what-reviews-don-t-tell-you)')];
    const r = validateInternalLinks(body, KNOWN);
    expect(r.fixed).toEqual([
      { from: 'espresso-machines-what-reviews-don-t-tell-you', to: 'espresso-machines-what-reviews-dont-tell-you' },
    ]);
    expect((r.body[0].markDefs![0] as any).href).toBe('/blog/espresso-machines-what-reviews-dont-tell-you');
  });

  it('only removes the offending mark when a span carries several', () => {
    const body = [
      {
        _type: 'block',
        markDefs: [
          { _type: 'link', _key: 'bad', href: '/blog/no-such-post-at-all' },
          { _type: 'link', _key: 'good', href: '/blog/best-steamwell-alternatives-compact-espresso-machines' },
        ],
        children: [{ _type: 'span', text: 'x', marks: ['strong', 'bad'] }],
      },
    ];
    const r = validateInternalLinks(body, KNOWN);
    expect(r.body[0].children![0].marks).toEqual(['strong']);
    expect(r.body[0].markDefs!.map((m: any) => m._key)).toEqual(['good']);
  });
});

describe('validateInternalLinksMarkdown', () => {
  it('leaves valid links and non-blog links alone', () => {
    const md = `See [the guide](/blog/${KNOWN[3]}) and [pricing](/pricing) or [elsewhere](https://example.com/blog/x).`;
    const r = validateInternalLinksMarkdown(md, KNOWN);
    expect(r.body).toBe(md);
    expect(r.fixed).toEqual([]);
    expect(r.stripped).toEqual([]);
  });

  it('repairs an apostrophe-mangled slug and keeps an optional title', () => {
    const r = validateInternalLinksMarkdown(`Read [this](/blog/${KNOWN[0].replace('dont', 'don-t')} "Tip").`, KNOWN);
    expect(r.body).toBe(`Read [this](/blog/${KNOWN[0]} "Tip").`);
    expect(r.fixed).toHaveLength(1);
  });

  it('strips an unknown slug but keeps the anchor text, and unwraps malformed parentheses', () => {
    const r = validateInternalLinksMarkdown(
      `A [gone](/blog/not-a-real-post) and [wrapped]((/blog/${KNOWN[3]})).`,
      KNOWN,
    );
    expect(r.body).toBe(`A gone and [wrapped](/blog/${KNOWN[3]}).`);
    expect(r.stripped).toEqual(['not-a-real-post']);
  });

  it('does not touch images or fenced code', () => {
    const md = '![alt](/blog/nope.png)\n\n```md\n[x](/blog/nope)\n```\n';
    expect(validateInternalLinksMarkdown(md, KNOWN).body).toBe(md);
  });

  it('resolves same-site absolute URLs when a site domain is given', () => {
    const r = validateInternalLinksMarkdown('[a](https://brewline.example/blog/missing-post)', KNOWN, {
      siteDomain: 'brewline.example',
    });
    expect(r.body).toBe('a');
  });
});
