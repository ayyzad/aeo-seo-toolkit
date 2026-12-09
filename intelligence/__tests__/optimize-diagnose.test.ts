import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../shared/lib/gsc.js', () => ({
  getPagePerformance: vi.fn(),
  getDailyPageMetrics: vi.fn(),
}));

import { getPagePerformance, getDailyPageMetrics } from '../../shared/lib/gsc.js';
import { diagnoseArticles } from '../optimize/diagnose.js';

describe('diagnoseArticles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('classifies diverging: impressions up, position worsening', async () => {
    vi.mocked(getPagePerformance).mockResolvedValue([
      {
        page: 'https://brewline.example/blog/test-article',
        slug: 'test-article',
        impressions: 80,
        clicks: 0,
        ctr: 0,
        position: 5.7,
        topQueries: [{ query: 'test query', impressions: 80, clicks: 0, position: 5.7 }],
      },
    ]);

    vi.mocked(getDailyPageMetrics).mockResolvedValue(
      Array.from({ length: 21 }, (_, i) => ({
        date: `2026-03-${String(i + 1).padStart(2, '0')}`,
        impressions: 2 + i * 0.5,
        clicks: 0,
        ctr: 0,
        position: 4 + i * 0.1,
      })),
    );

    const results = await diagnoseArticles('sc-domain:brewline.example', 20);

    expect(results).toHaveLength(1);
    expect(results[0].signal).toBe('diverging');
    expect(results[0].impressionSlope).toBeGreaterThan(0);
    expect(results[0].positionSlope).toBeGreaterThan(0);
  });

  it('classifies healthy: position improving', async () => {
    vi.mocked(getPagePerformance).mockResolvedValue([
      {
        page: 'https://brewline.example/blog/good-article',
        slug: 'good-article',
        impressions: 50,
        clicks: 5,
        ctr: 0.1,
        position: 3.0,
        topQueries: [{ query: 'good query', impressions: 50, clicks: 5, position: 3.0 }],
      },
    ]);

    vi.mocked(getDailyPageMetrics).mockResolvedValue(
      Array.from({ length: 21 }, (_, i) => ({
        date: `2026-03-${String(i + 1).padStart(2, '0')}`,
        impressions: 5,
        clicks: 1,
        ctr: 0.2,
        position: 6 - i * 0.15,
      })),
    );

    const results = await diagnoseArticles('sc-domain:brewline.example', 20);

    expect(results).toHaveLength(1);
    expect(results[0].signal).toBe('healthy');
  });

  it('classifies striking-distance: position 10-20', async () => {
    vi.mocked(getPagePerformance).mockResolvedValue([
      {
        page: 'https://brewline.example/blog/almost-there',
        slug: 'almost-there',
        impressions: 30,
        clicks: 0,
        ctr: 0,
        position: 14.0,
        topQueries: [{ query: 'almost query', impressions: 30, clicks: 0, position: 14.0 }],
      },
    ]);

    vi.mocked(getDailyPageMetrics).mockResolvedValue(
      Array.from({ length: 14 }, (_, i) => ({
        date: `2026-03-${String(i + 1).padStart(2, '0')}`,
        impressions: 3,
        clicks: 0,
        ctr: 0,
        position: 14,
      })),
    );

    const results = await diagnoseArticles('sc-domain:brewline.example', 20);

    expect(results).toHaveLength(1);
    expect(results[0].signal).toBe('striking-distance');
  });

  it('skips articles below min impressions', async () => {
    vi.mocked(getPagePerformance).mockResolvedValue([]);

    const results = await diagnoseArticles('sc-domain:brewline.example', 100);

    expect(results).toHaveLength(0);
    expect(getDailyPageMetrics).not.toHaveBeenCalled();
  });
});
