import { describe, expect, it } from 'vitest';
import { assertSafeId, DEFAULT_SITE_ID, isSafeId } from '../safe-args.js';

describe('isSafeId', () => {
  it('accepts plain slugs and site ids', () => {
    expect(isSafeId('best-espresso-machines-2026')).toBe(true);
    expect(isSafeId('example-site')).toBe(true);
    expect(isSafeId('A1')).toBe(true);
    expect(isSafeId(DEFAULT_SITE_ID)).toBe(true);
  });

  it('rejects shell metacharacters, whitespace, paths and leading hyphens', () => {
    for (const bad of ['a; rm -rf /', 'a b', 'a$(id)', 'a`id`', 'a&&b', 'a|b', '../x', 'a/b', '--dry-run', '-x', '', 'a\nb']) {
      expect(isSafeId(bad)).toBe(false);
    }
  });

  it('rejects non-strings', () => {
    expect(isSafeId(undefined)).toBe(false);
    expect(isSafeId(42)).toBe(false);
    expect(isSafeId(null)).toBe(false);
  });
});

describe('assertSafeId', () => {
  it('returns the value when safe', () => {
    expect(assertSafeId('brewline-guide', 'slug')).toBe('brewline-guide');
  });

  it('throws naming what was refused', () => {
    expect(() => assertSafeId('x; echo hi', 'slug')).toThrow(/unsafe slug/);
  });
});
