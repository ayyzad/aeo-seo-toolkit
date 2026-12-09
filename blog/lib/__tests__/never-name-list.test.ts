import { describe, expect, it } from 'vitest';
import { neverNameOf } from '../never-name-list.js';

const names = (list: ReturnType<typeof neverNameOf>) => list.map((n) => (typeof n === 'string' ? n : n.name));

describe('neverNameOf: the site list plus the brand registry', () => {
  const site = { id: 'example-site', neverName: ['Steamwell', 'Acme Roasters'], mayName: ['Grindhouse'] };
  it('adds the registry competitors, matched as written', () => {
    const list = neverNameOf(site);
    expect(names(list)).toContain('Cuppa & Co');
    expect(list.find((n) => typeof n !== 'string' && n.name === 'Cuppa & Co')).toMatchObject({ exact: true, domains: ['cuppaco.example'] });
  });
  it('keeps each of the site list names once, as plain (any-case) names', () => {
    const list = neverNameOf(site);
    expect(list.filter((n) => (typeof n === 'string' ? n : n.name).toLowerCase() === 'steamwell')).toEqual(['Steamwell']);
  });
  it('leaves out the names the site may print', () => {
    expect(names(neverNameOf(site))).not.toContain('Grindhouse');
  });
  it('adds nothing for a site with no list of its own', () => {
    expect(neverNameOf({ id: 'example-site' })).toEqual([]);
  });
});
