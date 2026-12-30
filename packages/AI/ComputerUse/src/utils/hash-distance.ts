/**
 * Pure Hamming-distance comparison helpers for 64-bit hex dHash strings.
 * Kept free of Node-only dependencies (e.g. `pngjs`) so browser bundles such as
 * the extension host can import trace utilities safely.
 */

/** Popcount for a single hex nibble (0–15). */
const NIBBLE_BITS: readonly number[] = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/**
 * Hamming distance (number of differing bits, 0–64) between two hex dHash
 * strings. Returns 64 (maximally different) if either hash is empty or the
 * lengths differ, so an unusable hash never registers as "similar".
 */
export function HashDistance(a: string, b: string): number {
    if (!a || !b || a.length !== b.length) {
        return 64;
    }
    let distance = 0;
    for (let i = 0; i < a.length; i++) {
        const xor = parseInt(a[i], 16) ^ parseInt(b[i], 16);
        distance += NIBBLE_BITS[xor];
    }
    return distance;
}

/** @deprecated Use {@link HashDistance}. */
export function hashDistance(a: string, b: string): number {
    return HashDistance(a, b);
}

/**
 * True when two frames are visually unchanged within `threshold` bits.
 * Default 3 tolerates spinner animation / anti-aliasing jitter while still
 * catching any real content change. Two empty hashes are NOT similar (we
 * cannot prove sameness without data).
 */
export function HashesSimilar(a: string, b: string, threshold: number = 3): boolean {
    if (!a || !b) {
        return false;
    }
    return HashDistance(a, b) <= threshold;
}

/** @deprecated Use {@link HashesSimilar}. */
export function hashesSimilar(a: string, b: string, threshold: number = 3): boolean {
    return HashesSimilar(a, b, threshold);
}
