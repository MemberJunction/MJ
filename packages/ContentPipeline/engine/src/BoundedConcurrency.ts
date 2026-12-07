/**
 * @fileoverview Shared bounded-concurrency worker pool and Knowledge Hub bounded-integer
 * concurrency setting resolver for `@memberjunction/content-pipeline`.
 *
 * @module @memberjunction/content-pipeline
 */

import { type IMetadataProvider, LogWarning, type UserInfo } from '@memberjunction/core';
import { ApplicationSettingEngine } from '@memberjunction/core-entities';

const KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';

/** Knowledge Hub `MJ: Application Settings` keys governing GraphStage batch concurrency and retries. */
export const CANON_GRAPH_SETTING_KEYS = {
    MaxRetries: 'canon.graph.maxRetries',
    ConceptMatchConcurrency: 'canon.graph.conceptMatchConcurrency',
    DocConcurrency: 'canon.graph.docConcurrency',
} as const;

/** Default bounded concurrency for per-section semantic concept matching (`canon.graph.conceptMatchConcurrency`). */
export const DEFAULT_CONCEPT_MATCH_CONCURRENCY = 6; // Balances per-section matching speed against vector/LLM rate limits

/** Upper bound for per-section concept matching concurrency. */
export const MAX_CONCEPT_MATCH_CONCURRENCY = 32; // Caps parallel concept resolution workers to avoid provider bursts

/** Default bounded concurrency for multi-document GraphStage extraction batches (`canon.graph.docConcurrency`). */
export const DEFAULT_GRAPH_DOC_CONCURRENCY = 7; // Allows standard small evaluation corpora to run concurrently while bounding larger batches

/** Upper bound for concurrent document GraphStage pipelines per batch. */
export const MAX_GRAPH_DOC_CONCURRENCY = 32; // Caps concurrent document extraction streams to prevent vendor rate-limit storms

/** Optional stop-predicate configuration for {@link RunWithBoundedConcurrency}. */
export interface BoundedConcurrencyOptions {
    /** Optional predicate checked atomically before dequeuing each next item (e.g. abort or cost cap). */
    readonly ShouldStop?: () => boolean;
}

/**
 * Executes `worker` over `items` with at most `concurrency` active async tasks at any moment.
 *
 * Workers dequeue in input index order and stop pulling further items as soon as `options.ShouldStop()`
 * returns `true` (in-flight items are allowed to settle cleanly so spend and errors are recorded).
 */
export async function RunWithBoundedConcurrency<T>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T, index: number) => Promise<void>,
    options?: BoundedConcurrencyOptions,
): Promise<void> {
    if (items.length === 0) {
        return;
    }
    const clampedConcurrency = Number.isFinite(concurrency) ? Math.max(1, Math.floor(concurrency)) : 1;
    const workerCount = Math.min(clampedConcurrency, items.length);
    let cursor = 0;

    const runners = Array.from({ length: workerCount }, async () => {
        while (cursor < items.length) {
            if (options?.ShouldStop?.()) {
                return;
            }
            const currentIndex = cursor++;
            await worker(items[currentIndex], currentIndex);
        }
    });
    await Promise.all(runners);
}

/**
 * Resolves a bounded integer Knowledge Hub setting (`[min, max]`) from an explicit override or
 * `ApplicationSettingEngine` (`canon.graph.*`, etc.), falling back safely to `defaultValue` when
 * Knowledge Hub metadata is unavailable in lightweight unit-test providers.
 */
export async function ResolveCanonBoundedIntSetting(params: {
    readonly Key: string;
    readonly DefaultValue: number;
    readonly Min: number;
    readonly Max: number;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Override?: number;
}): Promise<number> {
    const { Key: key, DefaultValue: defaultValue, Min: min, Max: max, ContextUser: contextUser, Provider: provider, Override: override } = params;
    if (override !== undefined) {
        if (Number.isFinite(override) && override >= min && override <= max) {
            return Math.floor(override);
        }
        LogWarning(`ResolveCanonBoundedIntSetting: override for '${key}' (${String(override)}) is outside [${min}, ${max}]; using default ${defaultValue}.`);
        return defaultValue;
    }

    const khAppID = (provider.Applications ?? []).find((a) => (a.Name ?? '').trim().toLowerCase() === KNOWLEDGE_HUB_APP_NAME.toLowerCase())?.ID;
    if (khAppID) {
        try {
            await ApplicationSettingEngine.Instance.Config(false, contextUser, provider);
        } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            LogWarning(`ResolveCanonBoundedIntSetting: failed loading Knowledge Hub setting '${key}'; using default ${defaultValue} (${detail})`);
            return defaultValue;
        }
    }

    const raw = khAppID
        ? ApplicationSettingEngine.Instance.GetSetting(key, khAppID) ?? ApplicationSettingEngine.Instance.GetSetting(key)
        : ApplicationSettingEngine.Instance.Loaded
          ? ApplicationSettingEngine.Instance.GetSetting(key)
          : undefined;
    const parsed = typeof raw === 'string' && raw.trim().length > 0 ? Number(raw.trim()) : NaN;
    if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
        return Math.floor(parsed);
    }
    if (typeof raw === 'string' && raw.trim().length > 0) {
        LogWarning(`ResolveCanonBoundedIntSetting: invalid setting '${key}'='${raw}' (expected [${min}, ${max}]); using default ${defaultValue}.`);
    }
    return defaultValue;
}
