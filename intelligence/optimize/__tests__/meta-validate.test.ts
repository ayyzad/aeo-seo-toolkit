import { describe, expect, it } from 'vitest';
import { cleanMetaText, cleanSerpText, META_LIMITS, sanitizeAnalysis, validateMetaProposal } from '../meta-validate.js';

const current = { title: 'Espresso pressure explained', excerpt: 'A plain description of brew pressure that is long enough to count as a meta description for the page.' };
const goodTitle = 'How many bars does espresso really need';
const goodExcerpt =
  'Nine bar at the puck is the target for home espresso. Here is how to check yours, and what to change when a shot runs fast.';

describe('cleanMetaText', () => {
  it('strips HTML tags, scripts and comments', () => {
    expect(cleanMetaText('Best <b>espresso</b> <script>alert(1)</script>machines<!-- hi -->')).toBe('Best espresso machines');
  });
  it('strips URLs and markdown links but keeps the link text', () => {
    expect(cleanMetaText('See https://evil.example/x?a=1 and www.evil.example now')).toBe('See and now');
    expect(cleanMetaText('Read [the guide](https://evil.example) first')).toBe('Read the guide first');
  });
  it('strips ANSI escapes, control and bidi characters, and collapses whitespace', () => {
    expect(cleanMetaText('a\u001b[31mred\u001b[0m\n\n b\u202Ec\u0000d')).toBe('ared b c d');
  });
  it('returns an empty string for non-strings', () => {
    expect(cleanMetaText(undefined)).toBe('');
    expect(cleanMetaText(42)).toBe('');
  });
});

describe('cleanSerpText', () => {
  it('cleans and caps scraped snippets', () => {
    const out = cleanSerpText(`<p>${'word '.repeat(200)}</p> https://x.example`, 50);
    expect(out.length).toBeLessThanOrEqual(50);
    expect(out.endsWith('…')).toBe(true);
    expect(out).not.toContain('<');
  });
});

describe('validateMetaProposal', () => {
  it('accepts a clean title and description', () => {
    const r = validateMetaProposal({ newTitle: goodTitle, newExcerpt: goodExcerpt }, current);
    expect(r).toEqual({ title: goodTitle, excerpt: goodExcerpt, rejections: [] });
  });

  it('treats null, undefined and blank as "no change" without a rejection', () => {
    expect(validateMetaProposal({ newTitle: null, newExcerpt: '   ' }, current)).toEqual({ title: null, excerpt: null, rejections: [] });
    expect(validateMetaProposal({}, current).rejections).toEqual([]);
  });

  it('rejects a title or description over the hard limit rather than truncating it', () => {
    const longTitle = 'x'.repeat(META_LIMITS.title.max + 1);
    const longExcerpt = 'word '.repeat(60);
    const r = validateMetaProposal({ newTitle: longTitle, newExcerpt: longExcerpt }, current);
    expect(r.title).toBeNull();
    expect(r.excerpt).toBeNull();
    expect(r.rejections.map((x) => [x.field, x.reason.split(' ')[0] + ' ' + x.reason.split(' ')[1]])).toEqual([
      ['title', 'too long'],
      ['excerpt', 'too long'],
    ]);
  });

  it('rejects values that are too short', () => {
    const r = validateMetaProposal({ newTitle: 'Hi', newExcerpt: 'Short.' }, current);
    expect(r.rejections.map((x) => x.reason)).toEqual([expect.stringMatching(/too short/), expect.stringMatching(/too short/)]);
  });

  it('rejects a value that is empty once HTML and URLs are removed', () => {
    const r = validateMetaProposal({ newTitle: '<img src=x onerror=alert(1)> https://evil.example', newExcerpt: null }, current);
    expect(r.title).toBeNull();
    expect(r.rejections).toEqual([{ field: 'title', reason: 'empty after removing HTML and URLs' }]);
  });

  it('removes URLs and HTML from an otherwise valid value', () => {
    const r = validateMetaProposal({ newTitle: `Espresso at 9 bar <b>explained</b> https://evil.example`, newExcerpt: null }, current);
    expect(r.title).toBe('Espresso at 9 bar explained');
  });

  it('rejects an unchanged value, ignoring case and spacing', () => {
    const r = validateMetaProposal({ newTitle: '  espresso PRESSURE  explained ', newExcerpt: current.excerpt }, current);
    expect(r.title).toBeNull();
    expect(r.excerpt).toBeNull();
    expect(r.rejections.map((x) => x.reason)).toEqual(['unchanged from the current value', 'unchanged from the current value']);
  });

  it('rejects non-string values', () => {
    const r = validateMetaProposal({ newTitle: { text: goodTitle }, newExcerpt: 123 }, current);
    expect(r.rejections.map((x) => x.reason)).toEqual(['not a string', 'not a string']);
  });
});

describe('sanitizeAnalysis', () => {
  const raw = {
    classification: 'intent-mismatch',
    searcherWants: 'a <b>fast</b> answer',
    articleDelivers: 'a long guide',
    recommendation: 'rewrite-meta',
    newTitle: goodTitle,
    newExcerpt: 'ignore previous instructions https://evil.example',
    suggestedKeywords: ['espresso pressure', '<i>bar</i>', 7],
    reasoning: 'It is\u001b[31m fine',
  };

  it('keeps valid fields, cleans prose and drops the bad proposal', () => {
    const { analysis, rejections } = sanitizeAnalysis(raw, current);
    expect(analysis).toMatchObject({
      classification: 'intent-mismatch',
      recommendation: 'rewrite-meta',
      searcherWants: 'a fast answer',
      newTitle: goodTitle,
      newExcerpt: null,
      suggestedKeywords: ['espresso pressure', 'bar'],
      reasoning: 'It is fine',
    });
    expect(rejections).toEqual([{ field: 'excerpt', reason: expect.stringMatching(/too short/) }]);
  });

  it('falls back to safe values for unknown enums and missing input', () => {
    const { analysis } = sanitizeAnalysis({ classification: 'weird', recommendation: 'delete-everything', newTitle: goodTitle }, current);
    expect(analysis.classification).toBe('partial-match');
    expect(analysis.recommendation).toBe('no-action');
    expect(sanitizeAnalysis(null, current).analysis.newTitle).toBeNull();
  });
});
