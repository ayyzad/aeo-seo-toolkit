import { describe, it, expect } from 'vitest';
import { INTERNAL_LINK_PATTERNS, isInternalLink } from '../05-verify.js';

describe('Internal link detection for verify stage', () => {
  it('exposes the patterns the verify stage actually uses', () => {
    expect(INTERNAL_LINK_PATTERNS.length).toBeGreaterThan(0);
  });

  it('detects relative blog links', () => {
    expect(isInternalLink('[Best apps](/blog/best-espresso-machines) for home baristas')).toBe(true);
  });

  it('detects relative site page links', () => {
    expect(isInternalLink('[Learn more](/warranty) about the Brewline warranty')).toBe(true);
    expect(isInternalLink('[See our FAQ](/faq) for details')).toBe(true);
  });

  it('detects absolute links to own domain', () => {
    expect(isInternalLink('Visit [brewline.example](https://brewline.example/blog/guide) for more', 'brewline.example')).toBe(true);
    expect(isInternalLink('Check [the machines](https://www.brewline.example/machines)', 'brewline.example')).toBe(true);
    expect(isInternalLink('Check [the machines](https://brewline.example)', 'https://brewline.example/')).toBe(true);
  });

  it('does not flag external links', () => {
    expect(isInternalLink('[Example Review](https://www.example.org/article/espresso) reports that', 'brewline.example')).toBe(false);
    expect(isInternalLink('According to [a study](https://example.net/study), pressure matters', 'brewline.example')).toBe(false);
    expect(isInternalLink('[Lookalike](https://notbrewline.example/x)', 'brewline.example')).toBe(false);
  });

  it('does not flag sentences without links', () => {
    expect(isInternalLink('Home espresso machines sold 3.2 million units in 2025.')).toBe(false);
  });

  it('detects any relative link starting with /', () => {
    expect(isInternalLink('[About us](/about) page')).toBe(true);
  });

  it('does not flag relative links without markdown syntax', () => {
    expect(isInternalLink('Visit /blog/some-article for more')).toBe(false);
  });
});
