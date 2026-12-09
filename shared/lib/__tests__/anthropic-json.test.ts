import { describe, it, expect } from 'vitest';
import { tryParseJson } from '../anthropic.js';

describe('tryParseJson', () => {
  it('parses a bare JSON object', () => {
    expect(tryParseJson('{"a":1}')).toEqual({ a: 1 });
  });

  it('parses a fenced ```json block', () => {
    expect(tryParseJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it('parses a fenced block with no language tag', () => {
    expect(tryParseJson('```\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it('parses JSON wrapped in prose', () => {
    expect(tryParseJson('Here is the result:\n{"a":1}\nHope that helps!')).toEqual({ a: 1 });
  });

  it('parses a JSON array', () => {
    expect(tryParseJson('[1,2,3]')).toEqual([1, 2, 3]);
  });

  it('handles braces inside string values', () => {
    expect(tryParseJson('{"tpl":"a {x} b","n":2}')).toEqual({ tpl: 'a {x} b', n: 2 });
  });

  it('recovers the object when the fence is unterminated (truncated preamble)', () => {
    expect(tryParseJson('```json\n{"a":1}')).toEqual({ a: 1 });
  });

  it('prefers the fenced block over stray braces in prose', () => {
    expect(tryParseJson('Consider {this} then:\n```json\n{"real":true}\n```')).toEqual({ real: true });
  });

  it('returns undefined for text with no JSON', () => {
    expect(tryParseJson('no json here at all')).toBeUndefined();
  });

  it('returns undefined for truncated/unbalanced JSON', () => {
    expect(tryParseJson('{"a":1, "b":')).toBeUndefined();
  });
});
