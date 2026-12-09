import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';

// Mock getSiteDir to point to temp directory
let tempDir: string;

vi.mock('../../sites/registry.js', () => ({
  getSiteDir: (siteId: string) => tempDir,
}));

import { loadClusters, getCluster, updateCluster, addSpoke } from '../cluster-registry.js';
import type { ClusterDef } from '../cluster-registry.js';

const SAMPLE_CLUSTERS: ClusterDef[] = [
  {
    id: 'test-cluster-1',
    title: 'Test Cluster One',
    targetKeyword: 'test keyword',
    description: 'A test cluster.',
    hubSlug: null,
    spokes: [],
    status: 'planning',
  },
  {
    id: 'test-cluster-2',
    title: 'Test Cluster Two',
    targetKeyword: 'another keyword',
    description: 'Another test cluster.',
    hubSlug: 'the-hub-article',
    spokes: [{ slug: 'spoke-one', anchorText: 'Spoke One' }],
    status: 'in-progress',
  },
];

describe('cluster-registry', () => {
  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'cluster-test-'));
    writeFileSync(
      resolve(tempDir, 'clusters.json'),
      JSON.stringify(SAMPLE_CLUSTERS, null, 2)
    );
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  describe('loadClusters', () => {
    it('returns all clusters from the file', () => {
      const clusters = loadClusters('test-site');
      expect(clusters).toHaveLength(2);
      expect(clusters[0].id).toBe('test-cluster-1');
      expect(clusters[1].id).toBe('test-cluster-2');
    });

    it('returns empty array when file does not exist', () => {
      rmSync(resolve(tempDir, 'clusters.json'));
      const clusters = loadClusters('test-site');
      expect(clusters).toEqual([]);
    });
  });

  describe('getCluster', () => {
    it('returns the matching cluster', () => {
      const cluster = getCluster('test-site', 'test-cluster-2');
      expect(cluster).not.toBeNull();
      expect(cluster!.title).toBe('Test Cluster Two');
      expect(cluster!.hubSlug).toBe('the-hub-article');
    });

    it('returns null for unknown cluster ID', () => {
      const cluster = getCluster('test-site', 'nonexistent');
      expect(cluster).toBeNull();
    });
  });

  describe('updateCluster', () => {
    it('updates fields on the target cluster', () => {
      updateCluster('test-site', 'test-cluster-1', {
        status: 'in-progress',
        hubSlug: 'new-hub',
      });
      const updated = getCluster('test-site', 'test-cluster-1');
      expect(updated!.status).toBe('in-progress');
      expect(updated!.hubSlug).toBe('new-hub');
      // Other fields unchanged
      expect(updated!.title).toBe('Test Cluster One');
    });

    it('throws for unknown cluster ID', () => {
      expect(() => updateCluster('test-site', 'nope', { status: 'complete' }))
        .toThrow('Cluster "nope" not found');
    });

    it('does not modify other clusters', () => {
      updateCluster('test-site', 'test-cluster-1', { status: 'complete' });
      const other = getCluster('test-site', 'test-cluster-2');
      expect(other!.status).toBe('in-progress');
    });
  });

  describe('addSpoke', () => {
    it('appends a new spoke to the cluster', () => {
      addSpoke('test-site', 'test-cluster-1', {
        slug: 'new-spoke',
        anchorText: 'New Spoke Article',
      });
      const cluster = getCluster('test-site', 'test-cluster-1');
      expect(cluster!.spokes).toHaveLength(1);
      expect(cluster!.spokes[0].slug).toBe('new-spoke');
    });

    it('does not duplicate an existing spoke', () => {
      addSpoke('test-site', 'test-cluster-2', {
        slug: 'spoke-one',
        anchorText: 'Different Anchor',
      });
      const cluster = getCluster('test-site', 'test-cluster-2');
      expect(cluster!.spokes).toHaveLength(1);
      // Anchor text unchanged (duplicate skipped, not updated)
      expect(cluster!.spokes[0].anchorText).toBe('Spoke One');
    });

    it('throws for unknown cluster ID', () => {
      expect(() => addSpoke('test-site', 'nope', { slug: 'x', anchorText: 'x' }))
        .toThrow('Cluster "nope" not found');
    });
  });
});
