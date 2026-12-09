import { describe, it, expect } from 'vitest';
import { buildBrandMatcher, findBrandMentions, parseBrandMap, summarizeBrandMentions, type BrandSpec } from '../brands.js';

const specs: BrandSpec[] = [
  { name: 'Brewline', role: 'own', aliases: ['brewline', 'brewline.example', 'brewline pro'], domains: ['brewline.example'] },
  { name: 'Steamwell (Whirlco)', role: 'competitor', aliases: ['Steamwell (Whirlco)', 'Steamwell'], domains: ['steamwell.example'] },
  {
    name: 'Cuppa & Co',
    role: 'competitor',
    aliases: ['cuppa & co', 'cuppaandco', 'cuppa'],
    domains: ['cuppa.example'],
    ambiguousWords: ['cuppa'],
    contextWords: ['espresso', 'coffee', 'machine', 'grinder'],
  },
  {
    name: 'Drip Coffee Club',
    role: 'competitor',
    aliases: ['drip coffee club', 'dripcoffeeclub.example'],
    domains: ['dripcoffeeclub.example'],
    ambiguousWords: ['drip'],
  },
  { name: 'Grindhouse', role: 'competitor', aliases: ['grindhouse', 'grindhouse grinders'], domains: ['grindhouse.example'], ambiguousWords: ['grindhouse'], contextWords: ['grinder', 'espresso', 'burr'] },
];
const matchers = specs.map(buildBrandMatcher);
const names = (text: string) => findBrandMentions(text, matchers).map((m) => m.name);

describe('findBrandMentions', () => {
  it('ignores "The Grindhouse:" as a film heading but catches Grindhouse in a coffee context', () => {
    expect(names('#### The Grindhouse: A Retrospective of Cult Cinema')).toEqual([]);
    expect(names('Grindhouse sells burr grinders for home espresso.')).toEqual(['Grindhouse']);
  });

  it('catches bare "Cuppa" in a coffee context and not as a cup of tea', () => {
    expect(names('## Steamwell vs. Cuppa: which espresso machine is better?')).toEqual(['Steamwell (Whirlco)', 'Cuppa & Co']);
    expect(names('Fancy a cuppa and a biscuit?')).toEqual([]);
  });

  it('matches Steamwell (Whirlco) by its bare alias', () => {
    expect(names('Steamwell descales itself automatically.')).toEqual(['Steamwell (Whirlco)']);
  });

  it('accepts an ambiguous name when it sits in a list with other brands', () => {
    expect(names('Popular options include Baratza, Cuppa, and Steamwell.')).toEqual(['Cuppa & Co', 'Steamwell (Whirlco)']);
  });

  it('does not match "drip coffee club" mid-sentence but does match the proper noun and the domain', () => {
    expect(names('We drip coffee club-style over ice every summer.')).toEqual([]);
    expect(names('Drip Coffee Club ships beans monthly.')).toEqual(['Drip Coffee Club']);
    expect(names('See dripcoffeeclub.example for the waitlist.')).toEqual(['Drip Coffee Club']);
  });

  it('matches the own brand by name, domain and product line', () => {
    expect(names('Brewline makes compact espresso machines.')).toEqual(['Brewline']);
    expect(names('See brewline.example for details.')).toEqual(['Brewline']);
    expect(names('The Brewline Pro has a built-in grinder.')).toEqual(['Brewline']);
  });

  it('prefers the longest alias at a position and reports positions', () => {
    const hits = findBrandMentions('Try Cuppa & Co espresso today.', matchers);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ name: 'Cuppa & Co', alias: 'cuppa & co', index: 4 });
  });

  it('requires word boundaries but allows a plural on the last word', () => {
    expect(names('steamwellesque machines')).toEqual([]);
    expect(names('cuppaandco is the shop')).toEqual(['Cuppa & Co']);
    expect(names('Steamwells are not a thing but Brewlines are.')).toEqual(['Steamwell (Whirlco)', 'Brewline']);
  });

  it('uses a brand\'s own context words, not a global list', () => {
    expect(names('A cuppa tea and a biscuit, with some pricing review.')).toEqual([]);
  });
});

describe('summarizeBrandMentions', () => {
  it('reports own mention index and unique competitors', () => {
    const s = summarizeBrandMentions('Steamwell and Cuppa & Co lead; Brewline is newer. Steamwell again.', matchers);
    expect(s.mentionsOwn).toBe(true);
    expect(s.ownIndex).toBe('Steamwell and Cuppa & Co lead; '.length);
    expect(s.competitors).toEqual(['Steamwell (Whirlco)', 'Cuppa & Co']); // order of first appearance
  });
});

describe('parseBrandMap', () => {
  it('reads the { brands: [] } object form used on disk', () => {
    expect(parseBrandMap({ brands: [{ name: 'Cuppa & Co', aliases: ['cuppa & co'] }] })).toEqual([
      { name: 'Cuppa & Co', aliases: ['cuppa & co'] },
    ]);
    expect(parseBrandMap([{ name: 'Steamwell' }])).toEqual([{ name: 'Steamwell' }]);
    expect(parseBrandMap({})).toEqual([]);
  });
});
