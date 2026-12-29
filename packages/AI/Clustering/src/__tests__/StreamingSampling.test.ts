import { describe, expect, it } from 'vitest';
import {
  BoundedClusterTopMSelector,
  ComputeVectorCentroidDistance,
  SeededReservoirSampler,
  SelectStratifiedUmapSample,
} from '../utils/StreamingSampling';
import {
  ClampRepresentativeSampleSize,
  ClampUmapSampleSize,
  DEFAULT_REPRESENTATIVE_SAMPLE_SIZE,
  DEFAULT_UMAP_SAMPLE_SIZE,
  MAX_REPRESENTATIVE_SAMPLE_SIZE,
  MAX_UMAP_SAMPLE_SIZE,
  MIN_UMAP_SAMPLE_SIZE,
} from '../types';

describe('StreamingSampling & Sample Size Clamping', () => {
  describe('ClampUmapSampleSize and ClampRepresentativeSampleSize', () => {
    it('clamps UmapSampleSize to [MIN_UMAP_SAMPLE_SIZE, MAX_UMAP_SAMPLE_SIZE] with 5000 default', () => {
      expect(ClampUmapSampleSize()).toBe(DEFAULT_UMAP_SAMPLE_SIZE);
      expect(ClampUmapSampleSize(Number.NaN)).toBe(DEFAULT_UMAP_SAMPLE_SIZE);
      expect(ClampUmapSampleSize(0)).toBe(MIN_UMAP_SAMPLE_SIZE);
      expect(ClampUmapSampleSize(1)).toBe(MIN_UMAP_SAMPLE_SIZE);
      expect(ClampUmapSampleSize(250.9)).toBe(250);
      expect(ClampUmapSampleSize(MAX_UMAP_SAMPLE_SIZE + 1000)).toBe(MAX_UMAP_SAMPLE_SIZE);
    });

    it('clamps RepresentativeSampleSize to [1, MAX_REPRESENTATIVE_SAMPLE_SIZE] with 12 default', () => {
      expect(ClampRepresentativeSampleSize()).toBe(DEFAULT_REPRESENTATIVE_SAMPLE_SIZE);
      expect(ClampRepresentativeSampleSize(Number.POSITIVE_INFINITY)).toBe(DEFAULT_REPRESENTATIVE_SAMPLE_SIZE);
      expect(ClampRepresentativeSampleSize(0)).toBe(1);
      expect(ClampRepresentativeSampleSize(-5)).toBe(1);
      expect(ClampRepresentativeSampleSize(18.7)).toBe(18);
      expect(ClampRepresentativeSampleSize(MAX_REPRESENTATIVE_SAMPLE_SIZE + 25)).toBe(MAX_REPRESENTATIVE_SAMPLE_SIZE);
    });
  });

  describe('SeededReservoirSampler', () => {
    it('retains all items when stream length <= capacity and bounds memory when stream exceeds capacity', () => {
      const small = new SeededReservoirSampler<string>(10, 42);
      small.AddMany(['a', 'b', 'c']);
      expect(small.Capacity).toBe(10);
      expect(small.TotalSeen).toBe(3);
      expect(small.Items()).toEqual(['a', 'b', 'c']);

      // Returned array is a defensive shallow copy
      const copy = small.Items();
      copy.push('mutated');
      expect(small.Items()).toEqual(['a', 'b', 'c']);

      const s1 = new SeededReservoirSampler<number>(25, 1337);
      const s2 = new SeededReservoirSampler<number>(25, 1337);
      for (let i = 0; i < 2000; i++) {
        s1.Add(i);
        s2.Add(i);
      }
      expect(s1.TotalSeen).toBe(2000);
      expect(s1.Items()).toHaveLength(25);
      expect(s1.Items()).toEqual(s2.Items());
      // Distinct keys without replacement
      expect(new Set(s1.Items()).size).toBe(25);
    });

    it('supports unseeded sampling and rejects non-positive capacities or non-finite seeds', () => {
      const unseeded = new SeededReservoirSampler<number>(5);
      unseeded.AddMany([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(unseeded.Items()).toHaveLength(5);

      expect(() => new SeededReservoirSampler<number>(0, 1)).toThrow(/capacity/);
      expect(() => new SeededReservoirSampler<number>(-3, 1)).toThrow(/capacity/);
      expect(() => new SeededReservoirSampler<number>(Number.NaN, 1)).toThrow(/capacity/);
      expect(() => new SeededReservoirSampler<number>(5, Number.NaN)).toThrow(/seed/);
      expect(() => new SeededReservoirSampler<number>(5, Number.POSITIVE_INFINITY)).toThrow(/seed/);
    });
  });

  describe('BoundedClusterTopMSelector', () => {
    it('keeps strictly the top-m nearest-to-centroid items per cluster with deterministic Key tie-breaking', () => {
      const selector = new BoundedClusterTopMSelector(3);
      expect(selector.MaxPerCluster).toBe(3);

      // Offer worst items first, then better items, plus distance ties
      const candidates = [
        { Key: 'k-far', Label: 'Far', ClusterIndex: 0, Distance: 0.9, Metadata: {} },
        { Key: 'k-mid', Label: 'Mid', ClusterIndex: 0, Distance: 0.5, Metadata: {} },
        { Key: 'k-tie-b', Label: 'Tie B', ClusterIndex: 0, Distance: 0.2, Metadata: {} },
        { Key: 'k-tie-a', Label: 'Tie A', ClusterIndex: 0, Distance: 0.2, Metadata: {} },
        { Key: 'k-tie-c', Label: 'Tie C', ClusterIndex: 0, Distance: 0.2, Metadata: {} },
        { Key: 'k-best', Label: 'Best', ClusterIndex: 0, Distance: 0.05, Metadata: {} },
        { Key: 'c1-a', Label: 'C1 A', ClusterIndex: 1, Distance: 0.4, Metadata: {} },
        { Key: 'c1-b', Label: 'C1 B', ClusterIndex: 1, Distance: 0.1, Metadata: {} },
      ];
      for (const item of candidates) {
        selector.Offer(item);
      }

      expect(selector.ClusterCount).toBe(2);
      expect(selector.TotalRetainedCount).toBe(5);

      const byCluster = selector.GetTopByCluster();
      expect(byCluster.get(0)?.map((c) => c.Key)).toEqual(['k-best', 'k-tie-a', 'k-tie-b']);
      expect(byCluster.get(1)?.map((c) => c.Key)).toEqual(['c1-b', 'c1-a']);
      expect(selector.GetAllOrdered().map((c) => c.Key)).toEqual(['k-best', 'k-tie-a', 'k-tie-b', 'c1-b', 'c1-a']);
    });

    it('ignores noise (-1) and non-finite distances, and rejects invalid maxPerCluster', () => {
      const selector = new BoundedClusterTopMSelector(2);
      selector.Offer({ Key: 'noise', Label: 'Noise', ClusterIndex: -1, Distance: 0, Metadata: {} });
      selector.Offer({ Key: 'nan', Label: 'NaN', ClusterIndex: 0, Distance: Number.NaN, Metadata: {} });
      selector.Offer({ Key: 'inf', Label: 'Inf', ClusterIndex: 0, Distance: Number.POSITIVE_INFINITY, Metadata: {} });

      expect(selector.ClusterCount).toBe(0);
      expect(selector.TotalRetainedCount).toBe(0);

      expect(() => new BoundedClusterTopMSelector(0)).toThrow(/maxPerCluster/);
      expect(() => new BoundedClusterTopMSelector(Number.NaN)).toThrow(/maxPerCluster/);
    });
  });

  describe('ComputeVectorCentroidDistance', () => {
    it('computes cosine, dotproduct, and euclidean distances and guards mismatched or empty vectors', () => {
      expect(ComputeVectorCentroidDistance([1, 0], [1, 0], 'cosine')).toBeCloseTo(0, 6);
      expect(ComputeVectorCentroidDistance([0, 1], [1, 0], 'cosine')).toBeCloseTo(1, 6);
      expect(ComputeVectorCentroidDistance([1, 0], [1, 0], 'dotproduct')).toBeCloseTo(0, 6);
      expect(ComputeVectorCentroidDistance([3, 4], [0, 0], 'euclidean')).toBeCloseTo(5, 6);

      expect(ComputeVectorCentroidDistance([], [], 'euclidean')).toBe(Number.POSITIVE_INFINITY);
      expect(ComputeVectorCentroidDistance([1, 2], [1, 2, 3], 'cosine')).toBe(Number.POSITIVE_INFINITY);
    });
  });

  describe('SelectStratifiedUmapSample', () => {
    it('guarantees at least one member per cluster when clusterCount <= sampleSize and replays deterministically', () => {
      const items = [
        ...Array.from({ length: 100 }, (_, i) => ({ Key: `a-${i}`, ClusterIndex: 0 })),
        ...Array.from({ length: 100 }, (_, i) => ({ Key: `b-${i}`, ClusterIndex: 1 })),
        { Key: 'rare-1', ClusterIndex: 2 },
        { Key: 'rare-2', ClusterIndex: 3 },
      ];

      const sampleA = SelectStratifiedUmapSample(items, (x) => x.ClusterIndex, 10, 777);
      const sampleB = SelectStratifiedUmapSample(items, (x) => x.ClusterIndex, 10, 777);

      expect(sampleA).toHaveLength(10);
      expect(sampleA).toEqual(sampleB);
      const clusters = new Set(sampleA.map((s) => s.ClusterIndex));
      expect(clusters).toEqual(new Set([0, 1, 2, 3]));
    });

    it('returns all items when length <= sampleSize and handles clusterCount > sampleSize cleanly', () => {
      const tiny = [
        { Key: 'a', ClusterIndex: 0 },
        { Key: 'b', ClusterIndex: 1 },
      ];
      const all = SelectStratifiedUmapSample(tiny, (x) => x.ClusterIndex, 10, 1);
      expect(all).toEqual(tiny);
      expect(all).not.toBe(tiny);

      const manyClusters = Array.from({ length: 12 }, (_, idx) => ({ Key: `c-${idx}`, ClusterIndex: idx }));
      const capped = SelectStratifiedUmapSample(manyClusters, (x) => x.ClusterIndex, 4, 99);
      expect(capped).toHaveLength(4);
      expect(new Set(capped.map((x) => x.Key)).size).toBe(4);
    });
  });
});
