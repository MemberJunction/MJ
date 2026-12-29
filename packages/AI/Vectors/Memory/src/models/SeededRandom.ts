/**
 * @fileoverview Lightweight, zero-dependency deterministic pseudo-random number
 * generator (Mulberry32) for reproducible clustering initialization, tie-breaking,
 * and sampled silhouette scoring.
 *
 * Pure TypeScript with no Node or DOM dependencies so it runs identically in
 * browsers, Node servers, and worker threads.
 *
 * @module @memberjunction/ai-vectors-memory
 */

/**
 * Function returning pseudo-random numbers uniformly distributed in `[0, 1)`.
 */
export type RandomGenerator = () => number;

/**
 * Creates a deterministic pseudo-random number generator backed by the 32-bit
 * Mulberry32 algorithm.
 *
 * Repeated calls with the same `seed` produce the exact same sequence of
 * floating-point values in `[0, 1)`.
 *
 * @param {number} seed - Finite numeric seed (truncated and coerced to an unsigned 32-bit integer)
 * @returns {RandomGenerator} Deterministic PRNG function returning values in `[0, 1)`
 * @throws {Error} When `seed` is not a finite number (`NaN`, `Infinity`, `-Infinity`)
 *
 * @example
 * ```typescript
 * const rng1 = CreateSeededRandom(42);
 * const rng2 = CreateSeededRandom(42);
 * // rng1() === rng2() on every invocation
 * ```
 *
 * @public
 */
export function CreateSeededRandom(seed: number): RandomGenerator {
  if (!Number.isFinite(seed)) {
    throw new Error(`Seed must be a finite number, got ${seed}`);
  }
  let state = Math.trunc(seed) >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
