/**
 * @fileoverview L2 unit-vector normalization and centroid re-normalization utilities.
 *
 * Cosine similarity and squared Euclidean (L2) distance produce identical rankings
 * when every embedding vector and centroid has unit L2 norm (`||v||_2 = 1`), because
 * `||u - v||_2^2 = 2 - 2 * cos(u, v)`.
 *
 * Remote or out-of-core clustering algorithms that optimize Euclidean distance (such as
 * streaming K-Means / E-Means) therefore produce exact cosine clustering when input chunks
 * are L2-normalized before dispatch and returned centroids are re-normalized afterward
 * (averaging unit vectors shrinks centroid norm below `1`).
 *
 * @module @memberjunction/clustering-engine
 */

import { ClusterInputVector } from '../types';

/** Default floating-point tolerance when verifying unit L2 norm. */
export const DEFAULT_UNIT_NORM_TOLERANCE = 1e-6; // Tuning: tolerance for unit-norm verification across float32/float64 rounding

/**
 * Compute the Euclidean (L2) norm `||v||_2` of a numeric vector using max-abs scaling
 * to guard against overflow and underflow on extreme magnitudes.
 *
 * Throws if any vector component is non-finite (`NaN`, `Infinity`, `-Infinity`).
 *
 * @param vector Input vector (`number[]` or `Float32Array`).
 * @returns Non-negative L2 norm (`0` for empty or all-zero vectors).
 */
export function VectorNormL2(vector: Float32Array | readonly number[]): number {
    if (vector.length === 0) {
        return 0;
    }

    let maxAbs = 0;
    for (let i = 0; i < vector.length; i++) {
        const value = vector[i];
        if (!Number.isFinite(value)) {
            throw new Error(`VectorNormL2: non-finite element at index ${i}`);
        }
        const abs = Math.abs(value);
        if (abs > maxAbs) {
            maxAbs = abs;
        }
    }

    if (maxAbs === 0) {
        return 0;
    }

    let scaledSumSq = 0;
    for (let i = 0; i < vector.length; i++) {
        const scaled = vector[i] / maxAbs;
        scaledSumSq += scaled * scaled;
    }
    return maxAbs * Math.sqrt(scaledSumSq);
}

/**
 * L2-normalize a single embedding vector to unit norm (`||v||_2 = 1`) so squared L2
 * distance rankings match cosine similarity exactly.
 *
 * Zero vectors (`[0, 0, ...]`) and empty vectors are returned safely as zero-filled
 * copies of the same length and array type without dividing by zero or producing `NaN`.
 *
 * @param vector Input vector (`Float32Array` or `readonly number[]`).
 * @returns Newly allocated unit-normalized vector (or zero vector when input norm is `0`)
 *   preserving the caller's `Float32Array` or `number[]` representation.
 */
export function NormalizeVectorL2(vector: Float32Array): Float32Array;
export function NormalizeVectorL2(vector: readonly number[]): number[];
export function NormalizeVectorL2(vector: Float32Array | readonly number[]): Float32Array | number[];
export function NormalizeVectorL2(vector: Float32Array | readonly number[]): Float32Array | number[] {
    const norm = VectorNormL2(vector);
    if (vector instanceof Float32Array) {
        return normalizeToFloat32Array(vector, norm);
    }
    return normalizeToNumberArray(vector, norm);
}

/**
 * L2-normalize a batch of vectors or {@link ClusterInputVector} chunks in-flight.
 *
 * When passed `ClusterInputVector[]`, preserves `Key`, `Label`, and `Metadata` while
 * replacing each `Vector` with its unit-normalized copy. Zero vectors remain zero-filled
 * with zero `NaN` values.
 *
 * @param vectors Array of {@link ClusterInputVector}, `Float32Array`, or `number[]`.
 * @returns Newly allocated array of unit-normalized entries.
 */
export function NormalizeBatchL2(vectors: readonly ClusterInputVector[]): ClusterInputVector[];
export function NormalizeBatchL2(vectors: readonly Float32Array[]): Float32Array[];
export function NormalizeBatchL2(vectors: readonly (readonly number[])[]): number[][];
export function NormalizeBatchL2(
    vectors: readonly ClusterInputVector[] | readonly Float32Array[] | readonly (readonly number[])[],
): ClusterInputVector[] | Float32Array[] | number[][] {
    if (vectors.length === 0) {
        return [];
    }

    const first = vectors[0];
    if (first instanceof Float32Array) {
        return (vectors as readonly Float32Array[]).map((vec) => NormalizeVectorL2(vec));
    }
    if (Array.isArray(first)) {
        return (vectors as readonly (readonly number[])[]).map((vec) => NormalizeVectorL2(vec));
    }
    return (vectors as readonly ClusterInputVector[]).map((item) => ({
        ...item,
        Vector: NormalizeVectorL2(item.Vector),
    }));
}

/**
 * Re-normalize cluster centroids to unit L2 norm so downstream cosine similarity
 * scoring and L2 nearest-centroid assignment stay mathematically aligned.
 *
 * Accepts either a `Map<number, number[]>` / `Map<number, Float32Array>` (the shape
 * returned on {@link VectorClusterResult.Centroids}) or an array of centroid vectors,
 * returning a newly allocated structure of the same shape. Zero centroids remain zero-filled
 * safely without `NaN`.
 *
 * @param centroids Map or array of cluster centroids.
 * @returns Newly allocated map or array with each centroid normalized to unit L2 norm.
 */
export function NormalizeCentroidsL2(centroids: ReadonlyMap<number, Float32Array>): Map<number, Float32Array>;
export function NormalizeCentroidsL2(centroids: ReadonlyMap<number, readonly number[]>): Map<number, number[]>;
export function NormalizeCentroidsL2(centroids: readonly Float32Array[]): Float32Array[];
export function NormalizeCentroidsL2(centroids: readonly (readonly number[])[]): number[][];
export function NormalizeCentroidsL2(
    centroids:
        | ReadonlyMap<number, Float32Array>
        | ReadonlyMap<number, readonly number[]>
        | readonly Float32Array[]
        | readonly (readonly number[])[],
): Map<number, Float32Array> | Map<number, number[]> | Float32Array[] | number[][] {
    if (!Array.isArray(centroids)) {
        return normalizeCentroidMap(centroids as ReadonlyMap<number, Float32Array> | ReadonlyMap<number, readonly number[]>);
    }
    const list = centroids as readonly Float32Array[] | readonly (readonly number[])[];
    if (list.length === 0) {
        return [];
    }
    if (list[0] instanceof Float32Array) {
        return (list as readonly Float32Array[]).map((c) => NormalizeVectorL2(c));
    }
    return (list as readonly (readonly number[])[]).map((c) => NormalizeVectorL2(c));
}

/**
 * Compute cosine similarity in `[-1, 1]` between two equal-length vectors.
 * Returns `0` if either vector is a zero vector (`||v||_2 = 0`).
 *
 * @param a First vector.
 * @param b Second vector.
 * @returns Cosine similarity in `[-1, 1]` (or `0` when either vector is zero-norm).
 */
export function CosineSimilarity(
    a: Float32Array | readonly number[],
    b: Float32Array | readonly number[],
): number {
    assertSameLength(a, b, 'CosineSimilarity');
    if (a.length === 0) {
        return 0;
    }

    const normA = VectorNormL2(a);
    const normB = VectorNormL2(b);
    if (normA === 0 || normB === 0) {
        return 0;
    }

    let dot = 0;
    for (let i = 0; i < a.length; i++) {
        dot += (a[i] / normA) * (b[i] / normB);
    }
    return Math.max(-1, Math.min(1, dot));
}

/**
 * Compute squared Euclidean (L2) distance `||a - b||_2^2` between two equal-length vectors.
 *
 * For unit-normalized vectors, `SquaredL2Distance(a, b) === 2 - 2 * CosineSimilarity(a, b)`.
 *
 * @param a First vector.
 * @param b Second vector.
 * @returns Non-negative squared L2 distance.
 */
export function SquaredL2Distance(
    a: Float32Array | readonly number[],
    b: Float32Array | readonly number[],
): number {
    assertSameLength(a, b, 'SquaredL2Distance');
    let sumSq = 0;
    for (let i = 0; i < a.length; i++) {
        const va = a[i];
        const vb = b[i];
        if (!Number.isFinite(va) || !Number.isFinite(vb)) {
            throw new Error(`SquaredL2Distance: non-finite element at index ${i}`);
        }
        const diff = va - vb;
        sumSq += diff * diff;
    }
    return sumSq;
}

function normalizeToFloat32Array(vector: Float32Array, norm: number): Float32Array {
    const out = new Float32Array(vector.length);
    if (norm === 0) {
        return out;
    }
    for (let i = 0; i < vector.length; i++) {
        out[i] = vector[i] / norm;
    }
    return out;
}

function normalizeToNumberArray(vector: readonly number[], norm: number): number[] {
    if (vector.length === 0) {
        return [];
    }
    if (norm === 0) {
        return new Array<number>(vector.length).fill(0);
    }
    const out = new Array<number>(vector.length);
    for (let i = 0; i < vector.length; i++) {
        out[i] = vector[i] / norm;
    }
    return out;
}

function normalizeCentroidMap(
    centroids: ReadonlyMap<number, Float32Array> | ReadonlyMap<number, readonly number[]>,
): Map<number, Float32Array> | Map<number, number[]> {
    const firstEntry = centroids.values().next();
    if (firstEntry.done) {
        return new Map<number, never>();
    }
    if (firstEntry.value instanceof Float32Array) {
        const out = new Map<number, Float32Array>();
        for (const [clusterId, centroid] of centroids as ReadonlyMap<number, Float32Array>) {
            out.set(clusterId, NormalizeVectorL2(centroid));
        }
        return out;
    }
    const out = new Map<number, number[]>();
    for (const [clusterId, centroid] of centroids as ReadonlyMap<number, readonly number[]>) {
        out.set(clusterId, NormalizeVectorL2(centroid));
    }
    return out;
}

function assertSameLength(
    a: Float32Array | readonly number[],
    b: Float32Array | readonly number[],
    caller: string,
): void {
    if (a.length !== b.length) {
        throw new Error(`${caller}: vector length mismatch (${a.length} vs ${b.length})`);
    }
}
