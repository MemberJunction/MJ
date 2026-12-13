/**
 * @fileoverview Bounded-memory streaming sampling and centroid-nearest selection utilities.
 *
 * Provides deterministic, O(sampleSize) and O(k * m) data structures so
 * {@link ClusteringEngine} can run sampled UMAP projection, sampled silhouette evaluation,
 * and centroid-nearest LLM representative selection at 100K+ vector scale without buffering
 * the full embedding corpus in Node memory.
 *
 * @module @memberjunction/clustering-engine
 */

import { CreateSeededRandom, RandomGenerator } from '@memberjunction/ai-vectors-memory';
import { ClusterDistanceMetric, ClusterPoint } from '../types';
import { CosineSimilarity, SquaredL2Distance } from './VectorNormalization';

/** Default fallback seed used for deterministic sampling when a caller omits `Seed`. */
const DEFAULT_FALLBACK_SAMPLE_SEED = 0x5f3759df; // Tuning: deterministic fallback seed for stratified/reservoir sampling

/** A single candidate member tracked inside {@link BoundedClusterTopMSelector}. */
export interface RepresentativeCandidate {
    /** Unique record/vector key. */
    Key: string;
    /** Display label surfaced to LLM cluster naming. */
    Label: string;
    /** Assigned zero-based cluster index. */
    ClusterIndex: number;
    /** Distance from this member's embedding to its cluster centroid (smaller is closer). */
    Distance: number;
    /** Optional metadata preserved for representative inspection. */
    Metadata: ClusterPoint['Metadata'];
}

/**
 * Deterministic Algorithm-R reservoir sampler holding at most `capacity` items
 * across an arbitrarily long stream (`O(capacity)` memory).
 */
export class SeededReservoirSampler<T> {
    private readonly capacity: number;
    private readonly rng: RandomGenerator;
    private readonly items: T[] = [];
    private totalSeen = 0;

    /**
     * @param capacity Maximum number of items retained in the reservoir (`>= 1`).
     * @param seed Optional deterministic PRNG seed (falls back to `Math.random` when omitted).
     */
    constructor(capacity: number, seed?: number) {
        if (!Number.isFinite(capacity) || Math.trunc(capacity) < 1) {
            throw new Error(`SeededReservoirSampler capacity must be a positive integer >= 1, got ${capacity}`);
        }
        if (seed !== undefined && !Number.isFinite(seed)) {
            throw new Error(`SeededReservoirSampler seed must be a finite number, got ${seed}`);
        }
        this.capacity = Math.trunc(capacity);
        this.rng = seed !== undefined ? CreateSeededRandom(seed) : () => Math.random();
    }

    /** Total number of items observed across all {@link Add} calls so far. */
    public get TotalSeen(): number {
        return this.totalSeen;
    }

    /** Maximum number of items retained by this sampler. */
    public get Capacity(): number {
        return this.capacity;
    }

    /** Offer one item from the stream into the bounded reservoir. */
    public Add(item: T): void {
        this.totalSeen++;
        if (this.items.length < this.capacity) {
            this.items.push(item);
            return;
        }
        const replaceIdx = Math.floor(this.rng() * this.totalSeen);
        if (replaceIdx < this.capacity) {
            this.items[replaceIdx] = item;
        }
    }

    /** Offer a batch of items from the stream into the bounded reservoir. */
    public AddMany(batch: readonly T[]): void {
        for (let i = 0; i < batch.length; i++) {
            this.Add(batch[i]);
        }
    }

    /** Return a shallow copy of the retained reservoir items. */
    public Items(): T[] {
        return this.items.slice();
    }
}

/**
 * Bounded per-cluster max-heap selector retaining the top-`m` members **nearest** each
 * cluster centroid (smallest `Distance`) in `O(k * m)` memory without sorting or storing
 * all `n` vectors.
 */
export class BoundedClusterTopMSelector {
    private readonly maxPerCluster: number;
    private readonly heaps = new Map<number, RepresentativeCandidate[]>();

    /**
     * @param maxPerCluster Maximum number of nearest-to-centroid representatives retained per cluster (`>= 1`).
     */
    constructor(maxPerCluster: number) {
        if (!Number.isFinite(maxPerCluster) || Math.trunc(maxPerCluster) < 1) {
            throw new Error(`BoundedClusterTopMSelector maxPerCluster must be >= 1, got ${maxPerCluster}`);
        }
        this.maxPerCluster = Math.trunc(maxPerCluster);
    }

    /** Configured per-cluster representative limit (`m`). */
    public get MaxPerCluster(): number {
        return this.maxPerCluster;
    }

    /** Number of clusters currently tracked. */
    public get ClusterCount(): number {
        return this.heaps.size;
    }

    /** Total representative entries currently held across all per-cluster heaps (`<= k * m`). */
    public get TotalRetainedCount(): number {
        let total = 0;
        for (const heap of this.heaps.values()) {
            total += heap.length;
        }
        return total;
    }

    /**
     * Consider one candidate for its assigned cluster's top-`m` nearest representatives.
     * Non-negative finite distances are required; outliers (`ClusterIndex < 0`) and
     * non-finite distances are ignored safely.
     */
    public Offer(candidate: RepresentativeCandidate): void {
        if (candidate.ClusterIndex < 0 || !Number.isFinite(candidate.Distance)) {
            return;
        }

        let heap = this.heaps.get(candidate.ClusterIndex);
        if (!heap) {
            heap = [];
            this.heaps.set(candidate.ClusterIndex, heap);
        }

        if (heap.length < this.maxPerCluster) {
            heap.push(candidate);
            siftUpMaxHeap(heap, heap.length - 1);
            return;
        }

        // Root of max-heap is the farthest (worst) item among the current top-m.
        if (compareCandidates(candidate, heap[0]) < 0) {
            heap[0] = candidate;
            siftDownMaxHeap(heap, 0);
        }
    }

    /**
     * Return retained representatives per cluster sorted closest-to-centroid first
     * (ascending `Distance`, deterministic `Key` tie-break).
     */
    public GetTopByCluster(): Map<number, RepresentativeCandidate[]> {
        const result = new Map<number, RepresentativeCandidate[]>();
        const sortedClusterIds = Array.from(this.heaps.keys()).sort((a, b) => a - b);
        for (const clusterId of sortedClusterIds) {
            const heap = this.heaps.get(clusterId)!;
            const ordered = heap.slice().sort(compareCandidates);
            result.set(clusterId, ordered);
        }
        return result;
    }

    /** Return a flat array of all retained representatives ordered by cluster index, then ascending distance. */
    public GetAllOrdered(): RepresentativeCandidate[] {
        const ordered: RepresentativeCandidate[] = [];
        for (const members of this.GetTopByCluster().values()) {
            ordered.push(...members);
        }
        return ordered;
    }
}

/**
 * Compute distance from a point vector to a cluster centroid under the configured metric.
 * Smaller values always mean closer to the centroid.
 */
export function ComputeVectorCentroidDistance(
    vector: readonly number[],
    centroid: readonly number[],
    metric: ClusterDistanceMetric,
): number {
    if (vector.length !== centroid.length || vector.length === 0) {
        return Number.POSITIVE_INFINITY;
    }
    if (metric === 'cosine' || metric === 'dotproduct') {
        return Math.max(0, 1 - CosineSimilarity(vector, centroid));
    }
    return Math.sqrt(Math.max(0, SquaredL2Distance(vector, centroid)));
}

/**
 * Deterministically select a stratified sample of up to `sampleSize` items across clusters
 * (guaranteeing at least one member per non-empty cluster when `clusterCount <= sampleSize`,
 * then filling remaining slots uniformly without replacement using `CreateSeededRandom`).
 */
export function SelectStratifiedUmapSample<T>(
    items: readonly T[],
    getClusterIndex: (item: T) => number,
    sampleSize: number,
    seed?: number,
): T[] {
    const cap = Math.max(2, Math.trunc(sampleSize));
    if (items.length <= cap) {
        return items.slice();
    }

    const rng = CreateSeededRandom(seed ?? DEFAULT_FALLBACK_SAMPLE_SEED);
    const buckets = new Map<number, T[]>();
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const cid = getClusterIndex(item);
        const list = buckets.get(cid);
        if (list) {
            list.push(item);
        } else {
            buckets.set(cid, [item]);
        }
    }

    const sortedClusterIds = Array.from(buckets.keys()).sort((a, b) => a - b);
    const selected: T[] = [];
    const remainderPool: T[] = [];

    if (sortedClusterIds.length <= cap) {
        for (const cid of sortedClusterIds) {
            const clusterItems = buckets.get(cid)!;
            const pickIdx = Math.floor(rng() * clusterItems.length);
            selected.push(clusterItems[pickIdx]);
            for (let i = 0; i < clusterItems.length; i++) {
                if (i !== pickIdx) {
                    remainderPool.push(clusterItems[i]);
                }
            }
        }
    } else {
        for (const cid of sortedClusterIds) {
            remainderPool.push(...buckets.get(cid)!);
        }
    }

    const remainingNeeded = Math.min(cap - selected.length, remainderPool.length);
    for (let i = 0; i < remainingNeeded; i++) {
        const swapIdx = i + Math.floor(rng() * (remainderPool.length - i));
        const chosen = remainderPool[swapIdx];
        remainderPool[swapIdx] = remainderPool[i];
        selected.push(chosen);
    }

    return selected;
}

/** Comparator: smaller distance is better; ties broken deterministically by `Key`. */
function compareCandidates(a: RepresentativeCandidate, b: RepresentativeCandidate): number {
    if (a.Distance !== b.Distance) {
        return a.Distance - b.Distance;
    }
    return a.Key.localeCompare(b.Key);
}

function siftUpMaxHeap(heap: RepresentativeCandidate[], index: number): void {
    let idx = index;
    while (idx > 0) {
        const parentIdx = (idx - 1) >> 1;
        if (compareCandidates(heap[idx], heap[parentIdx]) > 0) {
            const tmp = heap[parentIdx];
            heap[parentIdx] = heap[idx];
            heap[idx] = tmp;
            idx = parentIdx;
        } else {
            break;
        }
    }
}

function siftDownMaxHeap(heap: RepresentativeCandidate[], index: number): void {
    let idx = index;
    const len = heap.length;
    while (idx * 2 + 1 < len) {
        const left = idx * 2 + 1;
        const right = left + 1;
        let largest = idx;

        if (compareCandidates(heap[left], heap[largest]) > 0) {
            largest = left;
        }
        if (right < len && compareCandidates(heap[right], heap[largest]) > 0) {
            largest = right;
        }
        if (largest === idx) {
            break;
        }
        const tmp = heap[idx];
        heap[idx] = heap[largest];
        heap[largest] = tmp;
        idx = largest;
    }
}
