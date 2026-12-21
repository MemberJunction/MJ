/**
 * Fallback delay (ms) used when `requestIdleCallback` is unavailable (e.g. Safari/jsdom).
 * Rationale: 1500 ms yields the main thread past initial paint and first-view hydration
 * before warming lazy chunks in the background.
 */
const IDLE_PREFETCH_FALLBACK_DELAY_MS = 1500;

/**
 * Maximum idle wait timeout (ms) passed to `requestIdleCallback` so background prefetch still
 * runs within a few seconds even on continuously animated pages.
 */
const IDLE_PREFETCH_TIMEOUT_MS = 4000;

/** Queue low-priority Explorer startup work. The caller can cancel it on teardown or logout. */
export function ScheduleBrowserIdleWork(work: () => void): () => void {
  if (typeof globalThis.requestIdleCallback === 'function') {
    const id = globalThis.requestIdleCallback(work, { timeout: IDLE_PREFETCH_TIMEOUT_MS });
    return () => globalThis.cancelIdleCallback?.(id);
  }
  const timer = setTimeout(work, IDLE_PREFETCH_FALLBACK_DELAY_MS);
  return () => clearTimeout(timer);
}
