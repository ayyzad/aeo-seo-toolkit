import { describe, it, expect } from 'vitest';
import {
  findComparableSnapshot,
  findLastFullSnapshot,
  snapshotKey,
  type ScanSnapshot,
} from '../report.js';

function snap(o: Partial<ScanSnapshot>): ScanSnapshot {
  return { scannedAt: '2026-08-01T00:00:00Z', totalQueries: 0, ownVisibility: 0, ...o } as ScanSnapshot;
}

const ids = (n: number, prefix = 'p') => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);

describe('findComparableSnapshot', () => {
  const full1 = snap({ scannedAt: '2026-08-09T10:00:00Z', panelId: 'core', scope: 'full', promptIds: ids(45), totalQueries: 45, ownVisibility: 0.156 });
  const partial1 = snap({ scannedAt: '2026-08-11T10:00:00Z', panelId: 'core', scope: 'partial', clusterFilter: 'grinders', promptIds: ids(7, 'r'), totalQueries: 7, ownVisibility: 0 });
  const history = [full1, partial1];

  it('compares a full-panel scan with the last full-panel scan, skipping partial runs', () => {
    const current = snap({ scannedAt: '2026-08-23T10:00:00Z', panelId: 'core', scope: 'full', promptIds: ids(45), totalQueries: 45 });
    expect(findComparableSnapshot(history, current)).toBe(full1);
  });

  it('compares a partial scan only with an identical partial scan', () => {
    const current = snap({ scannedAt: '2026-08-23T10:00:00Z', panelId: 'core', scope: 'partial', clusterFilter: 'grinders', promptIds: ids(7, 'r'), totalQueries: 7 });
    expect(findComparableSnapshot(history, current)).toBe(partial1);
  });

  it('returns null when no earlier scan used the same prompt set', () => {
    const current = snap({ scannedAt: '2026-08-23T10:00:00Z', panelId: 'core', scope: 'partial', promptIds: ids(5, 'x'), totalQueries: 5 });
    expect(findComparableSnapshot(history, current)).toBeNull();
  });

  it('falls back to prompt count for legacy snapshots without promptIds', () => {
    const legacyFull = snap({ scannedAt: '2026-08-06T00:00:00Z', panelId: 'core', totalQueries: 45, ownVisibility: 0.1 });
    const legacyPartial = snap({ scannedAt: '2026-08-07T00:00:00Z', panelId: 'core', totalQueries: 5 });
    const current = snap({ scannedAt: '2026-08-23T00:00:00Z', panelId: 'core', totalQueries: 45 });
    expect(findComparableSnapshot([legacyFull, legacyPartial], current)).toBe(legacyFull);
  });

  it('never compares across panels', () => {
    const current = snap({ scannedAt: '2026-08-23T10:00:00Z', panelId: 'core-v3', scope: 'full', promptIds: ids(45), totalQueries: 45 });
    expect(findComparableSnapshot(history, current)).toBeNull();
  });

  it('ignores the current snapshot if it is already in history', () => {
    const current = snap({ scannedAt: '2026-08-23T10:00:00Z', panelId: 'core', scope: 'full', promptIds: ids(45), totalQueries: 45 });
    expect(findComparableSnapshot([...history, current], current)).toBe(full1);
  });
});

describe('snapshotKey', () => {
  it('is order-independent over prompt ids', () => {
    expect(snapshotKey({ panelId: 'p', promptIds: ['b', 'a'], totalQueries: 2 })).toBe(
      snapshotKey({ panelId: 'p', promptIds: ['a', 'b'], totalQueries: 2 }),
    );
  });
});

describe('findLastFullSnapshot', () => {
  it('skips partial scans and accepts legacy scans that cover most of the panel', () => {
    const history = [
      snap({ scannedAt: '2026-08-06', totalQueries: 5 }),
      snap({ scannedAt: '2026-08-09', totalQueries: 45, ownVisibility: 0.156 }),
      snap({ scannedAt: '2026-08-11', totalQueries: 7 }),
      snap({ scannedAt: '2026-08-12', scope: 'partial', totalQueries: 44 }),
    ];
    expect(findLastFullSnapshot(history)?.scannedAt).toBe('2026-08-09');
  });

  it('measures fullness against the current panel size when given, so an oversized pre-freeze scan does not hide later full scans', () => {
    const history = [
      snap({ scannedAt: '2026-08-03', totalQueries: 67, panelId: 'core' }),
      snap({ scannedAt: '2026-08-09', totalQueries: 45, panelId: 'core' }),
      snap({ scannedAt: '2026-08-11', totalQueries: 7, panelId: 'core' }),
    ];
    expect(findLastFullSnapshot(history)?.scannedAt).toBe('2026-08-03');
    expect(findLastFullSnapshot(history, { panelSize: 45 })?.scannedAt).toBe('2026-08-09');
  });

  it('only considers scans from the newest snapshot\'s panel', () => {
    const history = [snap({ scannedAt: 'old', totalQueries: 60, panelId: 'v1' }), snap({ scannedAt: 'new', totalQueries: 40, panelId: 'v2' })];
    expect(findLastFullSnapshot(history)?.scannedAt).toBe('new');
  });

  it('prefers an explicit full scope regardless of size', () => {
    const history = [snap({ scannedAt: 'a', totalQueries: 45 }), snap({ scannedAt: 'b', scope: 'full', totalQueries: 30 })];
    expect(findLastFullSnapshot(history)?.scannedAt).toBe('b');
  });

  it('returns null for empty history', () => {
    expect(findLastFullSnapshot([])).toBeNull();
  });
});
