import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@memberjunction/core', () => ({ LogError: vi.fn() }));

import { CreateSeededRandom } from '../models/SeededRandom';
import {
  ClampSilhouetteSampleSize,
  DEFAULT_SILHOUETTE_SAMPLE_SIZE,
  MAX_SILHOUETTE_SAMPLE_SIZE,
  MIN_SILHOUETTE_SAMPLE_SIZE,
  SimpleVectorService,
} from '../models/SimpleVectorService';
import { BaseVectorAccelerator, VectorClusterJob, VectorClusterJobResult } from '../models/VectorAccelerator';

function buildMultiClusterVectors(
  count: number,
  dims: number,
  clusterCount: number,
  seed: number
): Array<{ key: string; vector: number[] }> {
  const rng = CreateSeededRandom(seed);
  const centers: number[][] = [];
  for (let c = 0; c < clusterCount; c++) {
    const center = new Array<number>(dims).fill(0);
    center[c % dims] = 10 * (Math.floor(c / dims) + 1);
    centers.push(center);
  }
  const entries: Array<{ key: string; vector: number[] }> = [];
  for (let i = 0; i < count; i++) {
    const center = centers[i % clusterCount];
    const vec = center.map(v => v + (rng() - 0.5) * 0.8);
    entries.push({ key: `vec-${i}`, vector: vec });
  }
  return entries;
}

class RecordingAccelerator extends BaseVectorAccelerator {
  public Jobs: VectorClusterJob[] = [];
  public override ClusterAsync(job: VectorClusterJob): Promise<VectorClusterJobResult | null> {
    this.Jobs.push(job);
    return Promise.resolve(SimpleVectorService.RunClusterJob(job));
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('CreateSeededRandom (REQ-1.1.1)', () => {
  it('produces identical deterministic sequences across repeated invocations with the same seed', () => {
    const rngA = CreateSeededRandom(42);
    const rngB = CreateSeededRandom(42);

    const seqA = Array.from({ length: 20 }, () => rngA());
    const seqB = Array.from({ length: 20 }, () => rngB());

    expect(seqA).toEqual(seqB);
    for (const val of seqA) {
      expect(val).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThan(1);
    }
  });

  it('produces distinct sequences for different seeds and handles edge integer seeds', () => {
    const rngZero = CreateSeededRandom(0);
    const rngNeg = CreateSeededRandom(-42);
    const rngPos = CreateSeededRandom(42);

    const seqZero = Array.from({ length: 5 }, () => rngZero());
    const seqNeg = Array.from({ length: 5 }, () => rngNeg());
    const seqPos = Array.from({ length: 5 }, () => rngPos());

    expect(seqZero).not.toEqual(seqPos);
    expect(seqNeg).not.toEqual(seqPos);
  });

  it('throws on non-finite seeds', () => {
    expect(() => CreateSeededRandom(Number.NaN)).toThrow(/finite number/);
    expect(() => CreateSeededRandom(Number.POSITIVE_INFINITY)).toThrow(/finite number/);
    expect(() => CreateSeededRandom(Number.NEGATIVE_INFINITY)).toThrow(/finite number/);
  });
});

describe('SimpleVectorService deterministic seeded clustering (REQ-1.1.1)', () => {
  it('produces bit-for-bit identical K-Means assignments, centroids, and silhouette scores for the same Seed without calling Math.random', () => {
    const entries = buildMultiClusterVectors(120, 4, 4, 777);
    const svc1 = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    const svc2 = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    svc1.LoadVectors(entries);
    svc2.LoadVectors(entries);

    const randomSpy = vi.spyOn(Math, 'random');

    const res1 = svc1.KMeansCluster(4, 100, 'euclidean', 0.0001, { Seed: 42 });
    const res2 = svc2.KMeansCluster(4, 100, 'euclidean', 0.0001, { Seed: 42 });

    expect(randomSpy).not.toHaveBeenCalled();
    expect(res1.clusters).toEqual(res2.clusters);
    expect(res1.centroids).toEqual(res2.centroids);
    expect(res1.metadata).toEqual(res2.metadata);
  });

  it('produces identical DBSCAN assignments with the same Seed and deterministically breaks border-point ties', () => {
    // Two dense cores around x=-0.8..0 and x=1.6..2.4, with a shared border point 'bridge' at x=0.8.
    // Euclidean similarity threshold 1 - 0.5 = 0.5 corresponds to distance <= 1.0.
    // Core A (a1..a3 at -0.8, a4 at 0) and Core B (b4 at 1.6, b1..b3 at 2.4) are 1.6 apart (> 1.0),
    // while 'bridge' at x=0.8 reaches only a4 (0.8), b4 (0.8), and itself (3 < minPoints=4),
    // so whichever core expands first claims 'bridge'.
    const tieEntries = [
      { key: 'a1', vector: [-0.8, 0] },
      { key: 'a2', vector: [-0.8, 0] },
      { key: 'a3', vector: [-0.8, 0] },
      { key: 'a4', vector: [0, 0] },
      { key: 'b1', vector: [2.4, 0] },
      { key: 'b2', vector: [2.4, 0] },
      { key: 'b3', vector: [2.4, 0] },
      { key: 'b4', vector: [1.6, 0] },
      { key: 'bridge', vector: [0.8, 0] },
    ];

    const svc1 = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    const svc2 = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    svc1.LoadVectors(tieEntries);
    svc2.LoadVectors(tieEntries);

    const randomSpy = vi.spyOn(Math, 'random');

    const run1 = svc1.DBSCANCluster(0.5, 4, 'euclidean', undefined, { Seed: 1234 });
    const run2 = svc2.DBSCANCluster(0.5, 4, 'euclidean', undefined, { Seed: 1234 });

    expect(randomSpy).not.toHaveBeenCalled();
    expect(run1).toEqual(run2);

    // Sweep a small set of seeds to prove seeded DBSCAN tie-breaking explores different border-point ownerships
    const bridgeOwners = new Set<string>();
    for (let s = 1; s <= 12; s++) {
      const r = svc1.DBSCANCluster(0.5, 4, 'euclidean', undefined, { Seed: s });
      for (const members of r.clusters.values()) {
        if (members.includes('bridge')) {
          bridgeOwners.add(members.includes('a1') ? 'cluster-a' : 'cluster-b');
        }
      }
    }
    expect(bridgeOwners.size).toBe(2);
  });

  it('forwards Seed and SilhouetteSampleSize through KMeansClusterAsync and DBSCANClusterAsync worker jobs', async () => {
    const entries = buildMultiClusterVectors(80, 3, 3, 99);
    const accelerator = new RecordingAccelerator();
    const svc = new SimpleVectorService({ Accelerator: accelerator });
    svc.LoadVectors(entries);

    const asyncKm = await svc.KMeansClusterAsync(3, 50, 'euclidean', 0.0001, {
      Seed: 42,
      SilhouetteSampleSize: 50,
    });
    const syncKm = svc.KMeansCluster(3, 50, 'euclidean', 0.0001, {
      Seed: 42,
      SilhouetteSampleSize: 50,
    });

    expect(asyncKm).toEqual(syncKm);
    expect(accelerator.Jobs[0]).toMatchObject({
      Algorithm: 'kmeans',
      Seed: 42,
      SilhouetteSampleSize: 50,
    });

    const asyncDb = await svc.DBSCANClusterAsync(0.5, 3, 'euclidean', undefined, {
      Seed: 42,
      SilhouetteSampleSize: 50,
    });
    const syncDb = svc.DBSCANCluster(0.5, 3, 'euclidean', undefined, {
      Seed: 42,
      SilhouetteSampleSize: 50,
    });

    expect(asyncDb).toEqual(syncDb);
    expect(accelerator.Jobs[1]).toMatchObject({
      Algorithm: 'dbscan',
      Seed: 42,
      SilhouetteSampleSize: 50,
    });
  });
});

describe('sampled silhouette scoring and SilhouetteSampled metrics flags (REQ-1.1.2)', () => {
  it('clamps SilhouetteSampleSize to safe bounds and uses default when omitted', () => {
    expect(ClampSilhouetteSampleSize(undefined)).toBe(DEFAULT_SILHOUETTE_SAMPLE_SIZE);
    expect(ClampSilhouetteSampleSize(Number.NaN)).toBe(DEFAULT_SILHOUETTE_SAMPLE_SIZE);
    expect(ClampSilhouetteSampleSize(0)).toBe(MIN_SILHOUETTE_SAMPLE_SIZE);
    expect(ClampSilhouetteSampleSize(-50)).toBe(MIN_SILHOUETTE_SAMPLE_SIZE);
    expect(ClampSilhouetteSampleSize(1)).toBe(MIN_SILHOUETTE_SAMPLE_SIZE);
    expect(ClampSilhouetteSampleSize(500.9)).toBe(500);
    expect(ClampSilhouetteSampleSize(99_999)).toBe(MAX_SILHOUETTE_SAMPLE_SIZE);
  });

  it('rejects non-finite Seed in ComputeSilhouetteScore even on small exact datasets and produces deterministic ElbowMethod inertias', () => {
    const entries = buildMultiClusterVectors(40, 3, 3, 404);
    const svc = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    svc.LoadVectors(entries);

    const km = svc.KMeansCluster(3, 50, 'euclidean', 0.0001, { Seed: 42 });
    expect(() => svc.ComputeSilhouetteScore(km, 'euclidean', { Seed: Number.NaN })).toThrow(/finite number/);

    const elbow1 = svc.ElbowMethod(2, 4, 'euclidean', { Seed: 42 });
    const elbow2 = svc.ElbowMethod(2, 4, 'euclidean', { Seed: 42 });
    expect(Array.from(elbow1.entries())).toEqual(Array.from(elbow2.entries()));
  });

  it('computes exact score with silhouetteSampled=false for small n', () => {
    const entries = buildMultiClusterVectors(60, 4, 3, 101);
    const svc = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    svc.LoadVectors(entries);

    const km = svc.KMeansCluster(3, 100, 'euclidean', 0.0001, { Seed: 42 });
    expect(km.metadata?.silhouetteSampled).toBe(false);
    expect(km.metadata?.silhouetteSampleSize).toBe(60);

    const exact = svc.ComputeSilhouetteScore(km, 'euclidean', { Seed: 42 });
    expect(exact.Sampled).toBe(false);
    expect(exact.SampleSize).toBe(60);
    expect(exact.Score).toBe(km.metadata?.silhouetteScore);
  });

  it('caps pairwise evaluation at default sample size (2,500) on 4,000 points and marks silhouetteSampled=true', () => {
    const entries = buildMultiClusterVectors(4000, 4, 4, 2026);
    const svc = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    svc.LoadVectors(entries);

    const km1 = svc.KMeansCluster(4, 50, 'euclidean', 0.0001, { Seed: 42 });
    const km2 = svc.KMeansCluster(4, 50, 'euclidean', 0.0001, { Seed: 42 });

    expect(km1.metadata?.silhouetteSampled).toBe(true);
    expect(km1.metadata?.silhouetteSampleSize).toBe(DEFAULT_SILHOUETTE_SAMPLE_SIZE);
    expect(km1.metadata?.silhouetteScore).toBeGreaterThan(0.5);
    expect(km1.metadata).toEqual(km2.metadata);
    expect(km1.clusters).toEqual(km2.clusters);
  });

  it('honors custom SilhouetteSampleSize cap and remains accurate without O(n^2) cost', () => {
    const entries = buildMultiClusterVectors(4000, 4, 4, 3030);
    const svc = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    svc.LoadVectors(entries);

    const start = performance.now();
    const res = svc.KMeansCluster(4, 50, 'euclidean', 0.0001, {
      Seed: 7,
      SilhouetteSampleSize: 200,
    });
    const elapsedMs = performance.now() - start;

    expect(res.metadata?.silhouetteSampled).toBe(true);
    expect(res.metadata?.silhouetteSampleSize).toBe(200);
    expect(res.metadata?.silhouetteScore).toBeGreaterThan(0.5);
    expect(elapsedMs).toBeLessThan(2000);
  });

  it('handles edge cases safely without NaN (identical vectors across clusters, single cluster)', () => {
    const svc = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    svc.LoadVectors([
      { key: 'v1', vector: [1, 0] },
      { key: 'v2', vector: [1, 0] },
      { key: 'v3', vector: [1, 0] },
      { key: 'v4', vector: [1, 0] },
    ]);

    const identicalClusters = {
      clusters: new Map<number, string[]>([
        [0, ['v1', 'v2']],
        [1, ['v3', 'v4']],
      ]),
    };
    const identicalScore = svc.ComputeSilhouetteScore(identicalClusters, 'euclidean', { Seed: 1 });
    expect(identicalScore.Score).toBe(0);
    expect(Number.isNaN(identicalScore.Score)).toBe(false);

    const singleCluster = svc.KMeansCluster(1, 50, 'euclidean', 0.0001, { Seed: 1 });
    expect(singleCluster.metadata?.silhouetteScore).toBe(0);
    expect(singleCluster.metadata?.silhouetteSampled).toBe(false);
  });
});
