import { describe, it, expect } from 'vitest';
import { assessConversionReliability, pullConversionJoin } from '../conversions.js';
import { buildSeoSnapshot } from '../snapshot.js';
import { GraphBuilder } from '../../../ontology/graph.js';
import { loadOntologyMaps, seedMapObjects } from '../../../ontology/maps.js';
import { ingestSeoSnapshot } from '../../../ontology/ingest/seo.js';
import { synthesizeDecisions } from '../../../decisions/rules/seo.js';

const rows = [
  { path: '/blog/dialing-in-espresso', sessions: 500, conversions: 40 },
  { path: '/blog/descaling-your-machine', sessions: 400, conversions: 0 },
];

describe('assessConversionReliability', () => {
  const base = { event: 'purchase', rows, startDate: '2026-07-06' };
  it('trusts a configured event that fired and predates the window', () => {
    expect(assessConversionReliability({ ...base, eventCreatedAt: '2026-01-02' }).reliable).toBe(true);
    expect(assessConversionReliability(base).reliable).toBe(true);
  });
  it('refuses when no event is configured', () => {
    expect(assessConversionReliability({ ...base, event: '' })).toMatchObject({ reliable: false, reason: expect.stringContaining('no primaryKeyEvent') });
  });
  it('refuses when GA4 rejected the event', () => {
    expect(assessConversionReliability({ ...base, error: 'Field keyEvents:purchase is not a valid metric' }).reliable).toBe(false);
  });
  it('refuses an event with no data', () => {
    const dead = rows.map((r) => ({ ...r, conversions: 0 }));
    expect(assessConversionReliability({ ...base, rows: dead })).toMatchObject({ reliable: false, reason: expect.stringContaining('fired 0 times') });
  });
  it('refuses an event created after the window opened', () => {
    expect(assessConversionReliability({ ...base, eventCreatedAt: '2026-07-20' }).reliable).toBe(false);
  });
});

describe('pullConversionJoin', () => {
  it('turns a failing pull into a flagged empty join instead of throwing', async () => {
    const j = await pullConversionJoin('2026-07-06', '2026-08-03', 'purchase', {
      landingConversions: async () => {
        throw new Error('quota');
      },
    });
    expect(j.reliable).toBe(false);
    expect(j.rows).toEqual([]);
  });
  it('ignores a missing admin scope when checking the creation date', async () => {
    const j = await pullConversionJoin('2026-07-06', '2026-08-03', 'purchase', {
      landingConversions: async () => rows,
      eventCreatedAt: async () => {
        throw new Error('403');
      },
    });
    expect(j.reliable).toBe(true);
  });
});

describe('GA4 conversions drive the conversion-gap rule with no vendor connected', () => {
  const siteId = 'example-site';
  const build = (reliable: boolean) => {
    const snap = buildSeoSnapshot({
      siteId,
      domain: 'brewline.example',
      startDate: '2026-07-06',
      endDate: '2026-08-03',
      gscPages: [],
      ga4Landings: [],
      ga4Configured: true,
      ga4Conversions: { event: 'purchase', reliable, rows },
    });
    const g = new GraphBuilder(siteId, snap.meta.window.id);
    seedMapObjects(g, loadOntologyMaps(siteId), siteId);
    ingestSeoSnapshot(g, siteId, snap, loadOntologyMaps(siteId));
    return { snap, decisions: synthesizeDecisions(g, siteId, snap.meta.window.id) };
  };

  it('carries conversions and all-channel sessions onto the snapshot, summing query-string variants', () => {
    const snap = buildSeoSnapshot({
      siteId, startDate: '2026-07-06', endDate: '2026-08-03', gscPages: [], ga4Configured: true,
      ga4Conversions: { event: 'purchase', reliable: true, rows: [...rows, { path: '/blog/dialing-in-espresso', sessions: 10, conversions: 1 }] },
    });
    const p = snap.pages.find((x) => x.page.id === 'dialing-in-espresso')!;
    expect(p.conversions).toMatchObject({ allChannelSessions: 510, conversions: 41, event: 'purchase' });
    expect(snap.meta.conversion).toEqual({ event: 'purchase', reliable: true });
  });

  it('flags a page with traffic and no conversions when the event is reliable', () => {
    const { decisions } = build(true);
    const gap = decisions.find((d) => d.type === 'conversion-gap' && d.subjectId.includes('descaling-your-machine'));
    expect(gap).toBeTruthy();
    expect(gap!.sources).toContain('ga4');
    expect(gap!.sources).not.toContain('singular');
  });

  it('says nothing about conversions when the event is not trusted', () => {
    const { decisions } = build(false);
    expect(decisions.some((d) => d.type === 'conversion-gap')).toBe(false);
  });
});
