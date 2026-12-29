/**
 * @fileoverview Per-run spend tracking for {@link GraphStage}'s `MaxCostPerRunUSD` cap, including the
 * "cost unknown" state of finding 86: a model call with no recorded cost is never counted as zero; it
 * marks the source so the rest of the run makes no further calls.
 *
 * @module @memberjunction/content-pipeline
 */

import type { StageContext } from '@memberjunction/content-pipeline-base';

/** Tracks cumulative USD spend per content source across items within a single pipeline run. */
export interface GraphExtractionCostTracker {
    GetSpend(sourceKey: string): number;
    AddSpend(sourceKey: string, deltaUSD: number): number;
    /**
     * Records that a model call for this source had an unknown cost (finding 86), so the cap cannot be
     * enforced for the rest of the run. A tracker without it stops only the current item.
     */
    MarkCostUnknown?(sourceKey: string): void;
    /** True once {@link MarkCostUnknown} was called for this source in this run. */
    IsCostUnknown?(sourceKey: string): boolean;
}

/** Spend per source, plus the sources whose spend became unknown, for one run. */
interface RunSpendState {
    Spend: Map<string, number>;
    Unknown: Set<string>;
}

/** Optional in-memory run spend tracker shared automatically per `context.Configuration` object. */
const RUN_COST_TRACKERS_BY_CONFIG = new WeakMap<Readonly<StageContext['Configuration']>, RunSpendState>();

function trackerOver(state: RunSpendState): GraphExtractionCostTracker {
    return {
        GetSpend: (sourceKey: string): number => state.Spend.get(sourceKey) ?? 0,
        AddSpend: (sourceKey: string, deltaUSD: number): number => {
            const safeDelta = Number.isFinite(deltaUSD) && deltaUSD > 0 ? deltaUSD : 0;
            const next = Number(((state.Spend.get(sourceKey) ?? 0) + safeDelta).toFixed(6));
            state.Spend.set(sourceKey, next);
            return next;
        },
        MarkCostUnknown: (sourceKey: string): void => {
            state.Unknown.add(sourceKey);
        },
        IsCostUnknown: (sourceKey: string): boolean => state.Unknown.has(sourceKey),
    };
}

/** The cost an extractor attached to an error it threw after a model call (`CostUSD`), if any. */
export function CostFromExtractionError(err: Error): number | null | undefined {
    if (!('CostUSD' in err)) {
        return undefined;
    }
    const cost = err.CostUSD;
    if (typeof cost === 'number') {
        return cost;
    }
    return cost === null ? null : undefined;
}

/** Creates an isolated per-run {@link GraphExtractionCostTracker} suitable for `context.Configuration.GraphCostTracker`. */
export function CreateGraphExtractionCostTracker(): GraphExtractionCostTracker {
    return trackerOver({ Spend: new Map<string, number>(), Unknown: new Set<string>() });
}

/**
 * The tracker for this run: `context.Configuration.GraphCostTracker` when one is injected, otherwise
 * one shared by every item run with the same `Configuration` object.
 */
export function ResolveGraphCostTracker(configuration: Readonly<StageContext['Configuration']>): GraphExtractionCostTracker {
    const injected = configuration['GraphCostTracker'];
    if (
        injected &&
        typeof injected === 'object' &&
        typeof (injected as Partial<GraphExtractionCostTracker>).GetSpend === 'function' &&
        typeof (injected as Partial<GraphExtractionCostTracker>).AddSpend === 'function'
    ) {
        return injected as GraphExtractionCostTracker;
    }
    let state = RUN_COST_TRACKERS_BY_CONFIG.get(configuration);
    if (!state) {
        state = { Spend: new Map<string, number>(), Unknown: new Set<string>() };
        RUN_COST_TRACKERS_BY_CONFIG.set(configuration, state);
    }
    return trackerOver(state);
}
