import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@memberjunction/core', () => ({ LogError: vi.fn() }));

import { SimpleVectorService } from '../models/SimpleVectorService';
import { BaseVectorAccelerator } from '../models/VectorAccelerator';

/**
 * `ElbowMethod` reads only the inertia of each K-Means run. It used to run the full
 * `KMeansCluster`, which also computes an O(n²·d) silhouette score per k that the elbow then
 * discarded, all synchronously on the calling thread. These cases pin that it no longer computes
 * the score, that its inertias are unchanged, and that `KMeansCluster` still reports the score.
 */

/** Three well-separated 2-D blobs of `perBlob` points each. */
function blobs(perBlob: number): SimpleVectorService {
    const service = new SimpleVectorService({ Accelerator: new BaseVectorAccelerator() });
    const centres: [number, number][] = [[0, 0], [10, 10], [-10, 10]];
    centres.forEach(([cx, cy], b) => {
        for (let i = 0; i < perBlob; i++) {
            service.AddVector(`b${b}-${i}`, [cx + (i % 3) * 0.1, cy + Math.floor(i / 3) * 0.1]);
        }
    });
    return service;
}

/** Replaces Math.random with a fixed sequence so two K-Means runs pick the same seeds. */
function seedRandom(): void {
    let state = 12345;
    vi.spyOn(Math, 'random').mockImplementation(() => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return state / 2147483648;
    });
}

describe('SimpleVectorService.ElbowMethod', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('does not compute a silhouette score for any k', () => {
        const service = blobs(6);
        const silhouette = vi.spyOn(service, 'SilhouetteScore');

        const results = service.ElbowMethod(1, 5);

        expect(results.size).toBe(5);
        expect(silhouette).not.toHaveBeenCalled();
    });

    it('returns the same inertia per k as KMeansCluster with the same seeds', () => {
        const service = blobs(6);

        for (let k = 1; k <= 4; k++) {
            seedRandom();
            const elbow = service.ElbowMethod(k, k).get(k);
            vi.restoreAllMocks();

            seedRandom();
            const direct = service.KMeansCluster(k, 100, 'euclidean').metadata?.inertia;
            vi.restoreAllMocks();

            expect(elbow).toBeDefined();
            expect(elbow).toBeCloseTo(direct ?? Number.NaN, 10);
        }
    });

    it('reports a falling inertia as k reaches the true cluster count', () => {
        const service = blobs(6);
        seedRandom();

        const results = service.ElbowMethod(1, 3);

        expect(results.get(3)!).toBeLessThan(results.get(1)!);
    });

    it('still validates the k range', () => {
        const service = blobs(2);
        expect(() => service.ElbowMethod(0, 2)).toThrow('Invalid k range');
        expect(() => service.ElbowMethod(3, 2)).toThrow('Invalid k range');
        expect(() => service.ElbowMethod(1, 1000)).toThrow('Invalid k range');
    });
});

describe('SimpleVectorService.KMeansCluster', () => {
    it('still computes and reports the silhouette score', () => {
        const service = blobs(6);
        const silhouette = vi.spyOn(service, 'SilhouetteScore');

        const result = service.KMeansCluster(3, 100, 'euclidean');

        expect(silhouette).toHaveBeenCalledTimes(1);
        expect(typeof result.metadata?.silhouetteScore).toBe('number');
        vi.restoreAllMocks();
    });
});
