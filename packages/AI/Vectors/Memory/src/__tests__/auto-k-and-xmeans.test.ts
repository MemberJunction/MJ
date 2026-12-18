import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@memberjunction/core', () => ({ LogError: vi.fn() }));

import { CreateSeededRandom } from '../models/SeededRandom';
import {
  DEFAULT_XMEANS_MAX_K,
  MAX_XMEANS_MAX_K,
  SimpleVectorService,
} from '../models/SimpleVectorService';
import { BaseVectorAccelerator } from '../models/VectorAccelerator';

function normalizeVector(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq) || 1;
  return vec.map(v => v / norm);
}

function buildSyntheticClusters(
  count: number,
  dims: number,
  clusterCount: number,
  spread: number,
  seed: number,
  unitNormalize: boolean = false
): Array<{ key: string; vector: number[] }> {
  const rng = CreateSeededRandom(seed);
  const centers: number[][] = [];
  for (let c = 0; c < clusterCount; c++) {
    const center = new Array<number>(dims).fill(0);
    center[c % dims] = unitNormalize ? 1 : 12 * (Math.floor(c / dims) + 1);
    centers.push(unitNormalize ? normalizeVector(center) : center);
  }
  const entries: Array<{ key: string; vector: number[] }> = [];
  for (let i = 0; i < count; i++) {
    const center = centers[i % clusterCount];
    const vec = center.map(v => v + (rng() - 0.5) * spread);
    entries.push({
      key: `pt-${i}`,
      vector: unitNormalize ? normalizeVector(vec) : vec,
    });
  }
  return entries;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SimpleVectorService.SuggestK (REQ-1.2.1)', () => {
  it('defaults to sampled silhouette strategy and accurately identifies true cluster counts', () => {
    for (const trueK of [3, 4, 5]) {
      const entries = buildSyntheticClusters(trueK * 30, 8, trueK, 0.8, 100 + trueK);
      const svc = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
      svc.LoadVectors(entries);

      const suggested = svc.SuggestK({ MinK: 2, MaxK: 8, Seed: 42 });
      expect(suggested).toBe(trueK);
    }
  });

  it('respects Seed deterministically without invoking Math.random and supports elbow and xmeans strategies', () => {
    const entries = buildSyntheticClusters(120, 4, 4, 0.7, 777);
    const svc = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    svc.LoadVectors(entries);

    const randomSpy = vi.spyOn(Math, 'random');
    const sil1 = svc.SuggestK({ Strategy: 'silhouette', MinK: 2, MaxK: 7, Seed: 42 });
    const sil2 = svc.SuggestK({ Strategy: 'silhouette', MinK: 2, MaxK: 7, Seed: 42 });
    const xm = svc.SuggestK({ Strategy: 'xmeans', MinK: 1, MaxK: 10, Seed: 42 });
    const elbow = svc.SuggestK({ Strategy: 'elbow', MinK: 2, MaxK: 7, Seed: 42 });

    expect(randomSpy).not.toHaveBeenCalled();
    expect(sil1).toBe(4);
    expect(sil2).toBe(4);
    expect(xm).toBe(4);
    expect(elbow).toBeGreaterThanOrEqual(2);
    expect(elbow).toBeLessThanOrEqual(7);
  });

  it('samples large corpora cleanly within SampleSize bounds and completes quickly', () => {
    const entries = buildSyntheticClusters(4000, 4, 4, 0.8, 999);
    const svc = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    svc.LoadVectors(entries);

    const start = performance.now();
    const k = svc.SuggestK({ Strategy: 'silhouette', MinK: 2, MaxK: 7, SampleSize: 300, Seed: 42 });
    const elapsedMs = performance.now() - start;

    expect(k).toBe(4);
    expect(elapsedMs).toBeLessThan(2000);
  });

  it('handles tiny, zero-variance, and invalid-seed inputs gracefully', () => {
    const tiny = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    tiny.LoadVectors([
      { key: 'a', vector: [1, 0] },
      { key: 'b', vector: [0, 1] },
    ]);
    expect(tiny.SuggestK({ Seed: 1 })).toBe(1);

    const flat = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    flat.LoadVectors(
      Array.from({ length: 12 }, (_, i) => ({ key: `flat-${i}`, vector: [3, 4, 5] }))
    );
    expect(flat.SuggestK({ Strategy: 'silhouette', Seed: 1 })).toBe(1);

    expect(() => flat.SuggestK({ Seed: Number.NaN })).toThrow(/finite number/);
  });
});

describe('SimpleVectorService.XMeansCluster (REQ-1.2.2)', () => {
  it('stops at K=1 on a cohesive single cluster without over-splitting', () => {
    const entries = buildSyntheticClusters(60, 4, 1, 1.0, 10);
    const svc = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    svc.LoadVectors(entries);

    const res = svc.XMeansCluster('euclidean', { Seed: 42 });
    expect(res.clusters.size).toBe(1);
    expect(res.clusters.get(0)?.length).toBe(60);
  });

  it('recovers true cluster counts on low-dimensional and high-dimensional unit-vector datasets (d >= 384)', () => {
    const lowD = buildSyntheticClusters(160, 8, 4, 0.8, 202);
    const lowSvc = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    lowSvc.LoadVectors(lowD);
    const lowRes = lowSvc.XMeansCluster('euclidean', { Seed: 42 });
    expect(lowRes.clusters.size).toBe(4);
    expect(lowRes.metadata?.silhouetteScore).toBeGreaterThan(0.5);

    // High-dimensional unit vectors where cluster size (30) < dims (384) and dims (768)
    const high384 = buildSyntheticClusters(90, 384, 3, 0.05, 303, true);
    const svc384 = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    svc384.LoadVectors(high384);
    const res384 = svc384.XMeansCluster('cosine', { Seed: 42 });
    expect(res384.clusters.size).toBe(3);
    expect(res384.metadata?.silhouetteScore).toBeGreaterThan(0.5);

    const high768 = buildSyntheticClusters(120, 768, 4, 0.04, 404, true);
    const svc768 = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    svc768.LoadVectors(high768);
    const res768 = svc768.XMeansCluster('cosine', { Seed: 42 });
    expect(res768.clusters.size).toBe(4);
  });

  it('respects MaxK, hard ceiling MAX_XMEANS_MAX_K, MinClusterSize, and CollectTimings opt-in', () => {
    const entries = buildSyntheticClusters(120, 8, 6, 0.6, 505);
    const svc = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    svc.LoadVectors(entries);

    const capped = svc.XMeansCluster('euclidean', { MaxK: 3, Seed: 42 });
    expect(capped.clusters.size).toBeLessThanOrEqual(3);

    const minSized = svc.XMeansCluster('euclidean', { MinClusterSize: 70, Seed: 42 });
    expect(minSized.clusters.size).toBe(1);

    const noTimingsA = svc.XMeansCluster('euclidean', { Seed: 42 });
    const noTimingsB = svc.XMeansCluster('euclidean', { Seed: 42 });
    expect(noTimingsA.metadata).toEqual(noTimingsB.metadata);
    expect(noTimingsA.metadata?.clusterDurationMs).toBeUndefined();
    expect(noTimingsA.metadata?.silhouetteDurationMs).toBeUndefined();

    const withTimings = svc.XMeansCluster('euclidean', { Seed: 42, CollectTimings: true });
    expect(withTimings.metadata?.clusterDurationMs).toBeGreaterThanOrEqual(0);
    expect(withTimings.metadata?.silhouetteDurationMs).toBeGreaterThanOrEqual(0);
    expect(DEFAULT_XMEANS_MAX_K).toBe(25);
    expect(MAX_XMEANS_MAX_K).toBe(50);

    const empty = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    const emptyRes = empty.XMeansCluster('euclidean');
    expect(emptyRes.clusters.size).toBe(0);
  });
});
