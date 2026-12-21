/**
 * @fileoverview What one item's run of {@link GraphStage} has done so far, its summary, and its outcome.
 *
 * @module @memberjunction/content-pipeline
 */

import { UUIDMap, UUIDSet } from '@memberjunction/global';
import { Outcome, type ExistingGraphConceptSeed, type ResolvedGraphOverlayConfig, type StageContext, type StageOutcome } from '@memberjunction/content-pipeline-base';
import { ComputeCostCapOvershootUSD } from '../BoundedConcurrency.js';
import type { InRunConceptVectorEntry } from '../graph/CanonVectorStore.js';
import type { ConceptReadabilityMemo } from './EntityConceptReadabilityReader.js';
import type {
    GraphStageConceptAccounting,
    GraphStageConceptDropReasons,
    GraphStageExecutionSummary,
} from './GraphStage.js';

/** What one item's extraction has done so far. */
export interface ExtractionRunState {
    SynthesizedResults: GraphStageExecutionSummary['SynthesizedResults'];
    /** Concept IDs written or bound in this run. */
    PersistedConceptIDs: UUIDSet;
    /** IDs of concept rows created in this run (from this item, so readable by its readers). */
    CreatedConceptIDs: UUIDSet;
    /**
     * Concepts created earlier in this run with their Canon embedding vectors, keyed by normalized
     * `ConceptID`, so section `i + 1` sees section `i`'s concept immediately even under remote
     * vector store indexing lag.
     */
    InRunConceptVectors: Map<string, InRunConceptVectorEntry>;
    PersistedConceptCount: number;
    PersistedEdgeCount: number;
    /** Raw concept candidates emitted across processed sections before stage/matcher filtering (Finding 1254). */
    RawExtractedConceptCount: number;
    /** Concept candidates resolved cleanly to an already-existing graph concept rather than inserting a new row (Finding 1254). */
    MatchedExistingConceptCount: number;
    /** Exact drop counts explaining `RawExtractedConceptCount - PersistedConceptCount - MatchedExistingConceptCount` (Finding 1254). */
    ConceptDropReasons: GraphStageConceptDropReasons;
    CachedSectionCount: number;
    /** Sections skipped because their current content/config hash previously hit a non-transient fatal model error (finding 116). */
    FatalSkippedSectionCount: number;
    ModelCallCount: number;
    /** Concurrent in-flight model calls whose extraction settled after an early stop/error and were discarded. */
    DiscardedInFlightModelCallCount?: number;
    RejectedEntryCount: number;
    RejectionReasons: string[];
    FailedSections: Array<{ SectionID: string; Reasons: string[] }>;
    /** Newly fatal section hashes (`sectionKey -> contentHash`) recorded during this run to persist in `MJ: Content Item Attributes`. */
    NewFatalSectionHashes: Map<string, string>;
    StoppedAtCostCap: boolean;
    CostUnknown: boolean;
    /** Highest observed per-call USD cost from concept matching in this run (avoids re-probing on subsequent sections). */
    MatcherEstimatedCallCostUSD?: number;
    /** True when the run stopped (cost cap or unknown cost) with sections still to extract (finding 110). */
    SectionsLeft: boolean;
    UnavailableReason: string | null;
    /** Section hashes to save: the loaded ones plus every section extracted successfully in this run. */
    NextHashes: Record<string, string>;
    HashesChanged: boolean;
    /**
     * Readability decided once per item (finding 114): each concept judged for this item's readers, and
     * the item-wide graph-permission answer.
     */
    ReadableByConceptID: UUIDMap<ExistingGraphConceptSeed | null>;
    ReadabilityMemo: ConceptReadabilityMemo;
    /** Optional per-run async mutex serializing readability cache updates during bounded-concurrent section execution. */
    RunReadabilityLocked?: <T>(work: () => Promise<T>) => Promise<T>;
}

/** A fresh run state that starts from the hashes already saved for the item. */
export function NewExtractionRunState(cachedHashes: Readonly<Record<string, string>>): ExtractionRunState {
    return {
        SynthesizedResults: [],
        PersistedConceptIDs: new UUIDSet(),
        CreatedConceptIDs: new UUIDSet(),
        InRunConceptVectors: new Map<string, InRunConceptVectorEntry>(),
        PersistedConceptCount: 0,
        PersistedEdgeCount: 0,
        RawExtractedConceptCount: 0,
        MatchedExistingConceptCount: 0,
        ConceptDropReasons: {
            ExtractorValidationRejected: 0,
            StageValidationRejected: 0,
            PolicyNotWritten: 0,
            SameNameConflictDedup: 0,
            TaxonomyOrBudgetCap: 0,
            SectionOrMatcherFailed: 0,
        },
        CachedSectionCount: 0,
        FatalSkippedSectionCount: 0,
        ModelCallCount: 0,
        DiscardedInFlightModelCallCount: 0,
        RejectedEntryCount: 0,
        RejectionReasons: [],
        FailedSections: [],
        NewFatalSectionHashes: new Map<string, string>(),
        StoppedAtCostCap: false,
        CostUnknown: false,
        SectionsLeft: false,
        UnavailableReason: null,
        NextHashes: { ...cachedHashes },
        HashesChanged: false,
        ReadableByConceptID: new UUIDMap<ExistingGraphConceptSeed | null>(),
        ReadabilityMemo: {},
    };
}

/** Records a section as failed: no hash is saved for it, so the next run extracts it again. */
export function FailSection(run: ExtractionRunState, sectionID: string, reasons: string[], context: StageContext): void {
    run.FailedSections.push({ SectionID: sectionID, Reasons: reasons });
    context.Log.Warning(`GraphStage: section '${sectionID}' failed and will be extracted again: ${reasons.join('; ')}`);
}

/** The summary attached to the record. */
export function BuildExecutionSummary(
    run: ExtractionRunState,
    graphID: string,
    overlayConfig: ResolvedGraphOverlayConfig,
    sectionCount: number,
    accumulatedCostUSD: number,
): GraphStageExecutionSummary {
    const dropReasons: GraphStageConceptDropReasons = { ...run.ConceptDropReasons };
    const droppedCount =
        dropReasons.ExtractorValidationRejected +
        dropReasons.StageValidationRejected +
        dropReasons.PolicyNotWritten +
        dropReasons.SameNameConflictDedup +
        dropReasons.TaxonomyOrBudgetCap +
        dropReasons.SectionOrMatcherFailed;
    const conceptAccounting: GraphStageConceptAccounting = {
        RawExtractedCount: run.RawExtractedConceptCount,
        SynthesizedCount: run.SynthesizedResults.length,
        PersistedNewCount: run.PersistedConceptCount,
        MatchedExistingCount: run.MatchedExistingConceptCount,
        DroppedCount: droppedCount,
        DropReasons: dropReasons,
    };

    return {
        GraphID: graphID,
        OverlayConfig: overlayConfig,
        SynthesizedResults: run.SynthesizedResults,
        PersistedConceptCount: run.PersistedConceptCount,
        PersistedEdgeCount: run.PersistedEdgeCount,
        ConceptAccounting: conceptAccounting,
        ProcessedSectionCount: sectionCount - run.CachedSectionCount - run.FatalSkippedSectionCount,
        CachedSectionCount: run.CachedSectionCount,
        ModelCallCount: run.ModelCallCount,
        DiscardedInFlightModelCallCount: run.DiscardedInFlightModelCallCount ?? 0,
        AccumulatedCostUSD: accumulatedCostUSD,
        CostCapUSD: overlayConfig.MaxCostPerRunUSD,
        CostCapOvershootUSD: ComputeCostCapOvershootUSD(accumulatedCostUSD, overlayConfig.MaxCostPerRunUSD),
        StoppedAtCostCap: run.StoppedAtCostCap,
        CostUnknown: run.CostUnknown,
        RejectedEntryCount: run.RejectedEntryCount,
        RejectionReasons: run.RejectionReasons,
        FailedSections: run.FailedSections,
        ...(run.UnavailableReason ? { UnavailableReason: run.UnavailableReason } : {}),
    };
}

/**
 * The run's outcome, most serious first: model unavailable, failed sections, unknown cost, cost cap.
 * A stop that leaves sections unextracted is a Retry (finding 110): the item's status is left as it is
 * and its retry schedule moves on, so the Graph process selects it again once the backoff has passed,
 * with fresh spend, and the sections already extracted are skipped by their hashes.
 */
export function FinalGraphOutcome(
    run: ExtractionRunState,
    overlayConfig: ResolvedGraphOverlayConfig,
    accumulatedCostUSD: number,
    targetGraphID: string,
    context: StageContext,
): StageOutcome {
    const discardedCount = run.DiscardedInFlightModelCallCount ?? 0;
    const discardedNote = discardedCount > 0 ? `, including ${discardedCount} discarded in-flight` : '';
    const counts = `${run.ModelCallCount} model call(s)${discardedNote} (${run.PersistedConceptCount} concept(s), ${run.PersistedEdgeCount} edge(s))`;
    const overshootUSD = ComputeCostCapOvershootUSD(accumulatedCostUSD, overlayConfig.MaxCostPerRunUSD);
    const overshootSuffix = overshootUSD > 0 ? `; overshoot: $${overshootUSD.toFixed(4)} USD` : '';
    const overshootStandaloneNote = overshootUSD > 0 ? ` (overshoot: $${overshootUSD.toFixed(4)} USD)` : '';
    const unknownCostNote = run.CostUnknown
        ? ` A model call's cost was unknown, so the cost cap ($${overlayConfig.MaxCostPerRunUSD.toFixed(4)} USD) could not be enforced; extraction stopped after that call.`
        : '';
    const leftNote = run.SectionsLeft ? ' The remaining sections will be extracted on a later run.' : '';
    const report = (msg: string): string => {
        context.Log.Warning(msg);
        context.ReportProgress(msg);
        return msg;
    };
    if (run.UnavailableReason) {
        return Outcome.Retry(report(`GraphStage incomplete: model became unavailable after ${counts}${overshootStandaloneNote}: ${run.UnavailableReason}.${unknownCostNote}`));
    }
    if (run.FailedSections.length > 0) {
        const first = run.FailedSections[0];
        return Outcome.Retry(
            report(
                `GraphStage incomplete: extraction failed for ${run.FailedSections.length} section(s), which will be extracted again ` +
                    `(first: '${first.SectionID}': ${first.Reasons.slice(0, 3).join('; ')}) after ${counts}${overshootStandaloneNote}.${unknownCostNote}`,
            ),
        );
    }
    if (run.CostUnknown) {
        const msg = report(`Cost cap could not be enforced after ${counts}${overshootStandaloneNote}.${unknownCostNote}${leftNote}`);
        return run.SectionsLeft ? Outcome.Retry(msg) : Outcome.Complete(msg);
    }
    if (run.StoppedAtCostCap) {
        return Outcome.Retry(
            report(
                `Stopped at per-source cost cap ($${accumulatedCostUSD.toFixed(4)} / $${overlayConfig.MaxCostPerRunUSD.toFixed(4)} USD${overshootSuffix}) after ${counts}.${leftNote}`,
            ),
        );
    }
    if (run.FatalSkippedSectionCount > 0 && run.CachedSectionCount === 0 && run.ModelCallCount === 0 && !run.SectionsLeft) {
        return Outcome.Fatal(
            report(
                `GraphStage skipped ${run.FatalSkippedSectionCount} section(s) that previously failed with non-transient fatal model errors`,
            ),
        );
    }
    context.ReportProgress(
        `extracted ${run.SynthesizedResults.length} concept(s) into graph '${targetGraphID}' (${run.ModelCallCount} model call(s)${discardedNote}, ${run.CachedSectionCount} cached)`,
    );
    return Outcome.Complete(
        `extracted ${run.SynthesizedResults.length} concept(s) (${run.PersistedConceptCount} persisted, ${run.PersistedEdgeCount} edge(s), ${run.CachedSectionCount} cached section(s))`,
    );
}
