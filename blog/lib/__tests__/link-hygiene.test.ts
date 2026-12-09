import { describe, it, expect } from 'vitest';
import { normalizeInternalLinks, capLinksPerUrl, applyLinkHygiene } from '../link-hygiene.js';

describe('normalizeInternalLinks', () => {
  it('collapses a doubled /blog/ prefix', () => {
    const md = 'See [the guide](/blog//blog/espresso-machine-guides).';
    expect(normalizeInternalLinks(md)).toBe('See [the guide](/blog/espresso-machine-guides).');
  });

  it('leaves a correct /blog/ link untouched', () => {
    const md = 'See [the guide](/blog/espresso-machine-guides).';
    expect(normalizeInternalLinks(md)).toBe(md);
  });

  it('leaves other relative links untouched', () => {
    const md = 'Read the [FAQ](/faq) and the [token page](/token).';
    expect(normalizeInternalLinks(md)).toBe(md);
  });

  it('does not rewrite external URLs that contain /blog/', () => {
    const md = 'Per [Syndigo](https://syndigo.com/blog/agentic-commerce-product-data/).';
    expect(normalizeInternalLinks(md)).toBe(md);
  });
});

describe('capLinksPerUrl', () => {
  it('keeps the first two links to a URL and flattens the rest', () => {
    const md = [
      '[first](https://braze.com/a)',
      '[second](https://braze.com/a)',
      '[third](https://braze.com/a)',
      '[fourth](https://braze.com/a)',
    ].join(' ');

    expect(capLinksPerUrl(md)).toBe(
      '[first](https://braze.com/a) [second](https://braze.com/a) third fourth',
    );
  });

  it('counts each URL independently', () => {
    const md = '[a](u1) [b](u1) [c](u1) [d](u2) [e](u2)';
    expect(capLinksPerUrl(md)).toBe('[a](u1) [b](u1) c [d](u2) [e](u2)');
  });

  it('never counts or alters images', () => {
    const md = '![cover](img.png) ![inline](img.png) ![third](img.png) [link](img.png)';
    expect(capLinksPerUrl(md)).toBe(md);
  });

  it('preserves anchor text exactly when flattening', () => {
    const md = '[x](u) [y](u) [a multi word anchor](u)';
    expect(capLinksPerUrl(md)).toBe('[x](u) [y](u) a multi word anchor');
  });

  it('respects a custom max', () => {
    expect(capLinksPerUrl('[a](u) [b](u)', 1)).toBe('[a](u) b');
  });

  it('leaves prose without links unchanged', () => {
    const md = 'No links here, just [brackets] and (parens).';
    expect(capLinksPerUrl(md)).toBe(md);
  });
});

describe('applyLinkHygiene', () => {
  it('normalizes paths before counting, so both forms share a cap', () => {
    const md = [
      '[one](/blog//blog/spoke)',
      '[two](/blog/spoke)',
      '[three](/blog//blog/spoke)',
    ].join(' ');

    expect(applyLinkHygiene(md)).toBe('[one](/blog/spoke) [two](/blog/spoke) three');
  });
});
