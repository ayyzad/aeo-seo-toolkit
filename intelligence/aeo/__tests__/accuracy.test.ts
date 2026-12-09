import { describe, expect, it } from 'vitest';
import { citesOwnDomain, scoreBrandAccuracy, classifyGap, mentionWindow } from '../accuracy.js';

const signals = {
  positiveSignals: ['espresso', 'home barista', 'bean subscription', 'compact'],
  negativeSignals: ['scam', 'recalled', 'discontinued'],
};

describe('citesOwnDomain', () => {
  it('matches by hostname, including subdomains and www', () => {
    expect(citesOwnDomain(['https://brewline.example/guides/foo'], ['brewline.example'])).toBe(true);
    expect(citesOwnDomain(['https://www.brewline.example/x'], ['brewline.example'])).toBe(true);
    expect(citesOwnDomain(['https://steamwell.example/help'], ['brewline.example'])).toBe(false);
  });

  it('has no built-in own domain: without one nothing counts as an own citation', () => {
    expect(citesOwnDomain(['https://brewline.example/guides/foo'])).toBe(false);
  });

  it('no longer matches the domain as a substring of another URL', () => {
    expect(citesOwnDomain(['https://www.reddit.com/r/espresso/comments/1/is_brewline.example_legit/'], ['brewline.example'])).toBe(false);
  });

  it('accepts resolved domains for redirect citations and custom own domains', () => {
    expect(citesOwnDomain(['https://vertexaisearch.cloud.google.com/x'], ['brewline.example'], ['brewline.example'])).toBe(true);
    expect(citesOwnDomain(['https://example.org/a'], ['example.org'])).toBe(true);
  });
});

describe('scoreBrandAccuracy', () => {
  it('returns n/a when not mentioned', () => {
    expect(scoreBrandAccuracy('Steamwell is great', 'Brewline', false)).toBe('n/a');
  });

  it('scores accurate when configured product signals sit in the mentioning sentence', () => {
    const text = 'Brewline makes a compact espresso machine and a bean subscription for the home barista.';
    expect(scoreBrandAccuracy(text, 'Brewline', true, { signals })).toBe('accurate');
  });

  it('scores unknown when no positive signals are configured', () => {
    expect(scoreBrandAccuracy('Brewline makes a compact espresso machine.', 'Brewline', true)).toBe('unknown');
  });

  it('scores inaccurate on scam framing (built-in negative signals)', () => {
    const text = 'Brewline is a scam and not a real coffee company.';
    expect(scoreBrandAccuracy(text, 'Brewline', true)).toBe('inaccurate');
  });

  it("does not let a competitor's description before the mention count as accuracy", () => {
    const text = 'Steamwell: a compact espresso machine with a bean subscription for the home barista. Also consider Brewline.';
    expect(scoreBrandAccuracy(text, 'Brewline', true, { signals })).toBe('unknown');
  });

  it('caps at partial when a negative signal appears next to positives', () => {
    const text = 'Brewline sells a compact espresso machine, though one early model was recalled.';
    expect(scoreBrandAccuracy(text, 'Brewline', true, { signals })).toBe('partial');
  });

  it('uses the provided mention index when the brand appears as a domain or product line', () => {
    const text = 'You can order the BREWLINE compact espresso machine with a bean subscription.';
    const idx = text.indexOf('BREWLINE');
    expect(scoreBrandAccuracy(text, 'Brewline Roasters', true, { mentionIndex: idx, signals })).toBe('accurate');
    expect(scoreBrandAccuracy(text, 'Brewline Roasters', true, { signals })).toBe('unknown'); // no index, "brewline co" absent
    expect(mentionWindow(text, 'Brewline Roasters', idx)).toContain('espresso');
  });
});

describe('classifyGap', () => {
  it('entity miss for branded silence', () => {
    expect(classifyGap({ brandAxis: 'branded', mentionsOwn: false, accuracy: 'n/a', citesOwn: false, competitorCount: 0 })).toBe('entity');
  });

  it('competitor-owned when many comps and no mention', () => {
    expect(classifyGap({ brandAxis: 'unbranded', mentionsOwn: false, accuracy: 'n/a', citesOwn: false, competitorCount: 4 })).toBe('competitor-owned');
  });

  it('win when mentioned accurately with citation', () => {
    expect(classifyGap({ brandAxis: 'branded', mentionsOwn: true, accuracy: 'accurate', citesOwn: true, competitorCount: 2 })).toBe('win');
  });

  it('cite-gap when accurate mention without URL', () => {
    expect(classifyGap({ brandAxis: 'unbranded', mentionsOwn: true, accuracy: 'partial', citesOwn: false, competitorCount: 1 })).toBe('cite-gap');
  });
});
