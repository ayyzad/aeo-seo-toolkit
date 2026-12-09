import { describe, it, expect } from 'vitest';
import { joinGscAndGa4 } from '../organic-join.js';

describe('joinGscAndGa4', () => {
  it('joins by slug and flags ctr-waste', () => {
    const joined = joinGscAndGa4(
      [
        {
          slug: 'best-steamwell-alternatives',
          impressions: 2000,
          clicks: 5,
          ctr: 0.002,
          position: 7.5,
        },
      ],
      [
        {
          path: '/blog/best-steamwell-alternatives',
          slug: 'best-steamwell-alternatives',
          sessions: 12,
          engagedSessions: 9,
          engagementRate: 0.75,
          bounceRate: 0.25,
          avgSessionDuration: 90,
          screenPageViews: 8,
          keyEvents: 0,
          keyEventRate: 0,
        },
      ],
    );

    expect(joined).toHaveLength(1);
    expect(joined[0].ga?.sessions).toBe(12);
    expect(joined[0].flags).toContain('ctr-waste');
    expect(joined[0].flags).toContain('snippet-gap');
  });

  it('flags content-gap on low engagement', () => {
    const joined = joinGscAndGa4(
      [
        {
          slug: 'some-post',
          impressions: 100,
          clicks: 20,
          ctr: 0.2,
          position: 4,
        },
      ],
      [
        {
          path: '/blog/some-post',
          slug: 'some-post',
          sessions: 20,
          engagedSessions: 4,
          engagementRate: 0.2,
          bounceRate: 0.8,
          avgSessionDuration: 10,
          screenPageViews: 22,
          keyEvents: 0,
          keyEventRate: 0,
        },
      ],
    );

    expect(joined[0].flags).toContain('content-gap');
  });

  it('includes GA-only landings', () => {
    const joined = joinGscAndGa4(
      [],
      [
        {
          path: '/blog/only-in-ga',
          slug: 'only-in-ga',
          sessions: 15,
          engagedSessions: 12,
          engagementRate: 0.8,
          bounceRate: 0.2,
          avgSessionDuration: 60,
          screenPageViews: 20,
          keyEvents: 1,
          keyEventRate: 0,
        },
      ],
    );

    expect(joined).toHaveLength(1);
    expect(joined[0].slug).toBe('only-in-ga');
    expect(joined[0].gsc.impressions).toBe(0);
  });
});
