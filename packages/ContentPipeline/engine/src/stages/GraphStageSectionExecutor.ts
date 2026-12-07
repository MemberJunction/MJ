/**
 * @fileoverview Section-level extraction orchestration (sequential and bounded-concurrency)
 * extracted from {@link GraphStage} to keep `GraphStage.ts` well-decomposed and concise.
 *
 * When `GraphMaxSectionConcurrency > 1`, vector candidate selection, grounding retrieval, and
 * model extraction execute in parallel across up to `concurrency` sections while validation,
 * in-run concept visibility, section hash updates, and overlay store commits remain strictly
 * sequential in ascending section order.
 *
 * @module @memberjunction/content-pipeline
 */

import {
    ExistingGraphConceptSeed,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    GraphExtractionSectionInput,
    IGraphModelExtractor,
    Outcome,
    ResolvedGraphOverlayConfig,
    SchemaGroundingTarget,
    StageContext,
    StageOutcome,
} from '@memberjunction/content-pipeline-base';
import { LookupFetchedVector } from '../graph/CanonVectorStore.js';
import { CostFromExtractionError, type GraphExtractionCostTracker } from './GraphExtractionCostTracker.js';
import type { IGraphOverlayStore } from './GraphStage.js';
import {
    ComputeSkippedSectionHash,
    type GraphItemState,
    HasRemainingSectionWithFingerprint,
    IsFatalModelExtractionError,
    NormalizeFatalSectionKey,
    NormalizeSkippedSectionKey,
} from './GraphStageItemState.js';
import { SectionCacheKey } from './GraphStageMultiTargetHelpers.js';
import { ConceptReadabilityReadError } from './EntityConceptReadabilityReader.js';
import { GroundingTargetReadError } from './EntityGroundingTargetReader.js';
import { type ExtractionRunState, FailSection } from './GraphStageRunState.js';
import {
    type ICanonVectorPipelineAdapter,
    type SectionRunInputs,
    ValidateAndPersistSection,
} from './GraphStageSectionPersister.js';
import {
    SelectLegacyInMemoryCandidates,
    SelectLegacyInMemoryGroundingTargets,
    SelectVectorPromptCandidates,
} from './GraphStageVectorAdapter.js';

// ResourceGuard: Sequential by default so strict per-run cost caps and in-run concept visibility hold unless callers opt in.
const DEFAULT_GRAPH_SECTION_CONCURRENCY = 1;

/** Shared inputs passed across sequential or concurrent section execution of one item. */
export interface SectionLoopInputs {
    readonly Sections: readonly GraphExtractionSectionInput[];
    readonly CachedHashes: Readonly<Record<string, string>>;
    readonly Shared: SectionRunInputs;
    readonly OverlayConfig: ResolvedGraphOverlayConfig;
    readonly Extractor: IGraphModelExtractor;
    readonly CostTracker: GraphExtractionCostTracker;
    readonly SpendKey: string;
    readonly Store: IGraphOverlayStore | null;
    readonly VectorAdapter: ICanonVectorPipelineAdapter | null;
    readonly StoredChunkVectors: ReadonlyMap<string, number[]>;
    /** Populated ONLY for injected non-DB in-memory test stores without a vector adapter. */
    readonly LegacyInMemoryConcepts?: ExistingGraphConceptSeed[];
    /** Loaded per-item fatal section hashes & retry state (Finding 116). */
    readonly ItemState: GraphItemState;
    /** Newly permanently skipped section hashes (`GraphSkipped:<section>`, Finding 137/139). */
    readonly NewSkippedSectionHashes: Map<string, string>;
    /** Active extraction prompt/model/config fingerprint folded into `GraphSkipped:*` keys (Finding 137). */
    readonly PromptFingerprint: string;
    /** Number of sections for which this item actually attempted model extraction (Finding 163). */
    SectionsAttempted: number;
    /** True when THIS item's own embedding backfill/grounding lookup triggered unknown cost (Finding 163). */
    ItemTriggeredUnknownCost: boolean;
    SkippedOverLimitCount: number;
    LastSkipReason: string | null;
    readonly ConceptMatchMinScoreOverride?: number;
}

type PreparedSectionOutcome =
    | {
          readonly Kind: 'fail';
          readonly SectionIdx: number;
          readonly Section: GraphExtractionSectionInput;
          readonly Reasons: string[];
      }
    | {
          readonly Kind: 'stop-before';
          readonly SectionIdx: number;
          readonly CostUnknown: boolean;
          readonly ItemTriggeredUnknownCost: boolean;
      }
    | {
          readonly Kind: 'aborted';
          readonly SectionIdx: number;
      }
    | {
          readonly Kind: 'thrown';
          readonly SectionIdx: number;
          readonly Section: GraphExtractionSectionInput;
          readonly Error: unknown;
          readonly HadRecordedCost: boolean;
      }
    | {
          readonly Kind: 'extracted';
          readonly SectionIdx: number;
          readonly Section: GraphExtractionSectionInput;
          readonly Result: ExtractSectionConceptsResult;
          readonly Candidates: ExistingGraphConceptSeed[];
          readonly GroundingTargets: SchemaGroundingTarget[];
      };

function resolveGraphSectionConcurrency(configuration: StageContext['Configuration']): number {
    const raw = configuration['GraphMaxSectionConcurrency'];
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 1) {
        return Math.floor(raw);
    }
    return DEFAULT_GRAPH_SECTION_CONCURRENCY;
}

function recordExtractionSpend(
    cost: number | null,
    run: ExtractionRunState,
    costTracker: GraphExtractionCostTracker,
    spendKey: string,
): void {
    if (cost === null) {
        run.CostUnknown = true;
        costTracker.MarkCostUnknown?.(spendKey);
        return;
    }
    costTracker.AddSpend(spendKey, cost);
}

/** Evaluates deterministic pre-skip checks (fatal, permanent media skip, cached hash) for one section. */
function evaluateSectionPreSkip(
    section: GraphExtractionSectionInput,
    loop: SectionLoopInputs,
    run: ExtractionRunState,
    context: StageContext,
): boolean {
    const { CachedHashes: cachedHashes, ItemState: itemState } = loop;
    const fatalKey = NormalizeFatalSectionKey(section.SectionID);
    if (itemState.FatalHashes.get(fatalKey) === section.ContentHash) {
        run.FatalSkippedSectionCount++;
        return true;
    }
    // Finding 137 & 139: check MediaSkippedOverLimit & fingerprint-keyed GraphSkipped:* BEFORE MediaLoadError.
    const skipKey = NormalizeSkippedSectionKey(section.SectionID);
    const skipTag = ComputeSkippedSectionHash(section.ContentHash, loop.PromptFingerprint, section.MediaContentTag);
    if (section.MediaSkippedOverLimit || itemState.SkippedHashes?.get(skipKey) === skipTag) {
        loop.SkippedOverLimitCount++;
        loop.LastSkipReason = section.SkipReason ?? loop.LastSkipReason ?? 'Media payload exceeded configured size limit';
        if (itemState.SkippedHashes?.get(skipKey) !== skipTag) {
            loop.NewSkippedSectionHashes.set(skipKey, skipTag);
            context.Log.Warning(`GraphStage: permanently skipping oversized section '${section.SectionID}': ${loop.LastSkipReason}`);
        }
        return true;
    }
    const cacheKey = SectionCacheKey(section);
    if (cachedHashes[cacheKey] === section.ContentHash) {
        run.CachedSectionCount++;
        return true;
    }
    return false;
}

/**
 * Prepares candidates/grounding for one section and runs the model extractor without mutating
 * persistence or ordered run summaries so workers can execute safely in parallel.
 */
async function prepareSectionExtraction(
    section: GraphExtractionSectionInput,
    sectionIdx: number,
    loop: SectionLoopInputs,
    run: ExtractionRunState,
    context: StageContext,
): Promise<PreparedSectionOutcome> {
    const { OverlayConfig: overlayConfig, Store: store, Shared: shared, VectorAdapter: vectorAdapter } = loop;
    if (section.MediaLoadError) {
        return { Kind: 'fail', SectionIdx: sectionIdx, Section: section, Reasons: [section.MediaLoadError] };
    }
    let candidates: ExistingGraphConceptSeed[];
    let groundingSelected: SchemaGroundingTarget[];

    if (vectorAdapter) {
        const chunkVector = LookupFetchedVector(loop.StoredChunkVectors, section.VectorRecordID);
        if (!section.VectorRecordID || !chunkVector) {
            return {
                Kind: 'fail',
                SectionIdx: sectionIdx,
                Section: section,
                Reasons: ['section chunk has no stored vector in Canon vector index; re-run Embed before Graph extraction'],
            };
        }

        try {
            candidates = await SelectVectorPromptCandidates(section, chunkVector, vectorAdapter, run, overlayConfig, store, context);
        } catch (err) {
            return {
                Kind: 'fail',
                SectionIdx: sectionIdx,
                Section: section,
                Reasons: [`existing concepts could not be retrieved or checked for this section's readers: ${err instanceof Error ? err.message : String(err)}`],
            };
        }

        try {
            const groundingRes = await vectorAdapter.QueryGroundingCandidates(
                chunkVector,
                overlayConfig.GroundingMode,
                vectorAdapter.Settings.PromptGroundingTopK,
                vectorAdapter.Settings.PromptGroundingOverfetchFactor,
                vectorAdapter.Settings.PromptGroundingMinScore,
            );
            groundingSelected = groundingRes.Selected;
            if (groundingRes.DroppedCount > 0) {
                context.Log.Info(
                    `GraphStage: section '${section.SectionID}': ${groundingRes.DroppedCount} relevant grounding target(s) not offered; the cap of ${vectorAdapter.Settings.PromptGroundingTopK} was reached`,
                );
            }
        } catch (err) {
            return {
                Kind: 'fail',
                SectionIdx: sectionIdx,
                Section: section,
                Reasons: [`grounding targets could not be read for this section: ${err instanceof Error ? err.message : String(err)}`],
            };
        }
    } else {
        // Injected non-DB in-memory test store with no vector adapter (zero lexical word matching).
        try {
            candidates = await SelectLegacyInMemoryCandidates(section, loop.LegacyInMemoryConcepts ?? [], run, overlayConfig, store, context);
        } catch (err) {
            return {
                Kind: 'fail',
                SectionIdx: sectionIdx,
                Section: section,
                Reasons: [`existing concepts could not be checked for this section's readers: ${err instanceof Error ? err.message : String(err)}`],
            };
        }
        groundingSelected = SelectLegacyInMemoryGroundingTargets(
            section,
            shared.LegacyInMemoryGroundingTargets ?? [],
            overlayConfig.GroundingMode,
            context,
        );
    }

    // Finding 142 & 163: stop before calling the extractor if THIS item's own backfill/grounding embedding spend hit unknown cost or cap.
    const trackerUnknown = Boolean(loop.CostTracker.IsCostUnknown?.(loop.SpendKey));
    if (run.CostUnknown || trackerUnknown) {
        return { Kind: 'stop-before', SectionIdx: sectionIdx, CostUnknown: true, ItemTriggeredUnknownCost: true };
    }
    if (loop.CostTracker.GetSpend(loop.SpendKey) >= overlayConfig.MaxCostPerRunUSD) {
        return { Kind: 'stop-before', SectionIdx: sectionIdx, CostUnknown: false, ItemTriggeredUnknownCost: false };
    }

    loop.SectionsAttempted++;
    const request: ExtractSectionConceptsRequest = {
        GraphID: overlayConfig.GraphID!,
        OverlayConfig: overlayConfig,
        Section: section,
        ExistingConcepts: candidates,
        ConceptTypes: shared.ConceptTypes,
        GroundingTargets: groundingSelected,
        EdgeTypeRules: shared.EdgeTypeRules,
        AuthorityTiers: shared.AuthorityTiers,
        ContextUser: context.ContextUser,
        Provider: context.Provider,
        Signal: context.Signal,
        ReportProgress: (m) => context.ReportProgress(m),
    };
    try {
        const rawResult = await loop.Extractor.ExtractSection(request);
        if (rawResult.CostUSD !== undefined) {
            recordExtractionSpend(rawResult.CostUSD, run, loop.CostTracker, loop.SpendKey);
        } else if (rawResult.ModelResolved) {
            recordExtractionSpend(null, run, loop.CostTracker, loop.SpendKey);
        }
        return {
            Kind: 'extracted',
            SectionIdx: sectionIdx,
            Section: section,
            Result: rawResult,
            Candidates: candidates,
            GroundingTargets: groundingSelected,
        };
    } catch (err) {
        const cost = err instanceof Error ? CostFromExtractionError(err) : undefined;
        if (cost !== undefined) {
            recordExtractionSpend(cost, run, loop.CostTracker, loop.SpendKey);
        }
        return {
            Kind: 'thrown',
            SectionIdx: sectionIdx,
            Section: section,
            Error: err,
            HadRecordedCost: cost !== undefined,
        };
    }
}

/** Commits one prepared section outcome sequentially in `sectionIdx` order. */
async function commitPreparedSection(
    prepared: PreparedSectionOutcome,
    loop: SectionLoopInputs,
    run: ExtractionRunState,
    context: StageContext,
): Promise<'next' | 'stop' | 'skip-item'> {
    if (prepared.Kind === 'stop-before') {
        if (prepared.CostUnknown) {
            run.CostUnknown = true;
        } else {
            run.StoppedAtCostCap = true;
        }
        run.SectionsLeft = true;
        if (prepared.ItemTriggeredUnknownCost) {
            loop.ItemTriggeredUnknownCost = true;
        }
        return 'stop';
    }
    if (prepared.Kind === 'aborted') {
        return 'stop';
    }
    if (prepared.Kind === 'fail') {
        FailSection(run, prepared.Section.SectionID, prepared.Reasons, context);
        return 'next';
    }
    if (prepared.Kind === 'thrown') {
        if (prepared.HadRecordedCost) {
            run.ModelCallCount++;
        }
        const err = prepared.Error;
        run.FailedSections.push({
            SectionID: prepared.Section.SectionID,
            Reasons: [err instanceof Error ? err.message : String(err)],
        });
        if (!context.Signal.aborted && IsFatalModelExtractionError(err)) {
            run.NewFatalSectionHashes.set(NormalizeFatalSectionKey(prepared.Section.SectionID), prepared.Section.ContentHash);
        }
        throw err;
    }

    const { Section: section, Result: rawResult, Candidates: candidates, GroundingTargets: groundingSelected } = prepared;
    const { OverlayConfig: overlayConfig, Store: store, Shared: shared, VectorAdapter: vectorAdapter } = loop;

    // Finding 137 & 162: permanently skip sections whose media type is unsupported by all configured models.
    if (rawResult.MediaUnsupportedPermanent) {
        const skipKey = NormalizeSkippedSectionKey(section.SectionID);
        const skipTag = ComputeSkippedSectionHash(section.ContentHash, loop.PromptFingerprint, section.MediaContentTag);
        const skipReason = rawResult.SkipReason ?? rawResult.UnavailableReason ?? 'Media type is permanently unsupported by all configured extraction models';
        loop.SkippedOverLimitCount++;
        loop.LastSkipReason = skipReason;
        if (loop.ItemState.SkippedHashes?.get(skipKey) !== skipTag) {
            loop.NewSkippedSectionHashes.set(skipKey, skipTag);
            context.Log.Warning(`GraphStage: permanently skipping unsupported media section '${section.SectionID}': ${skipReason}`);
        }
        return 'next';
    }
    if (!rawResult.ModelResolved) {
        if (rawResult.CostUSD !== undefined) {
            run.ModelCallCount++;
        }
        run.UnavailableReason = rawResult.UnavailableReason ?? 'no runnable AI model resolved';
        return run.ModelCallCount === 0 && run.PersistedConceptCount === 0 ? 'skip-item' : 'stop';
    }
    run.ModelCallCount++;

    let succeeded: boolean;
    try {
        succeeded = await ValidateAndPersistSection(
            { Section: section, Result: rawResult, Candidates: candidates, GroundingTargets: groundingSelected },
            shared,
            overlayConfig,
            run,
            store,
            context,
            {
                VectorAdapter: vectorAdapter,
                CostTracker: loop.CostTracker,
                SpendKey: loop.SpendKey,
                ...(loop.ConceptMatchMinScoreOverride !== undefined
                    ? { ConceptMatchMinScoreOverride: loop.ConceptMatchMinScoreOverride }
                    : {}),
                LegacyInMemoryConcepts: loop.LegacyInMemoryConcepts,
            },
        );
    } catch (err) {
        if (err instanceof ConceptReadabilityReadError || err instanceof GroundingTargetReadError) {
            FailSection(run, section.SectionID, [`readability check failed: ${err.message}`], context);
            return 'next';
        }
        throw err;
    }
    if (succeeded) {
        run.NextHashes[SectionCacheKey(section)] = section.ContentHash;
        run.HashesChanged = true;
    }
    return 'next';
}

function checkPostCommitBudgetStop(
    sectionIdx: number,
    loop: SectionLoopInputs,
    run: ExtractionRunState,
): { Interruption: StageOutcome | null; LastIndex: number } | null {
    const moreToDo = HasRemainingSectionWithFingerprint(
        loop.Sections,
        sectionIdx,
        loop.CachedHashes,
        loop.ItemState,
        run.NewFatalSectionHashes,
        loop.NewSkippedSectionHashes,
        loop.PromptFingerprint,
    );
    const isCostUnknown = run.CostUnknown || Boolean(loop.CostTracker.IsCostUnknown?.(loop.SpendKey));
    if (moreToDo && (isCostUnknown || loop.CostTracker.GetSpend(loop.SpendKey) >= loop.OverlayConfig.MaxCostPerRunUSD)) {
        if (isCostUnknown) {
            run.CostUnknown = true;
        }
        run.StoppedAtCostCap = !isCostUnknown;
        run.SectionsLeft = true;
        return { Interruption: null, LastIndex: sectionIdx };
    }
    return null;
}

async function extractSectionsSequential(
    loop: SectionLoopInputs,
    run: ExtractionRunState,
    context: StageContext,
): Promise<{ Interruption: StageOutcome | null; LastIndex: number }> {
    const { Sections: sections, CostTracker: costTracker, SpendKey: spendKey, OverlayConfig: overlayConfig } = loop;
    for (let sectionIdx = 0; sectionIdx < sections.length; sectionIdx++) {
        const section = sections[sectionIdx];
        if (context.Signal.aborted) {
            return { Interruption: Outcome.Retry('cancelled during graph concept extraction'), LastIndex: sectionIdx };
        }
        if (evaluateSectionPreSkip(section, loop, run, context)) {
            continue;
        }
        if (costTracker.IsCostUnknown?.(spendKey)) {
            run.CostUnknown = true;
            run.SectionsLeft = true;
            return { Interruption: null, LastIndex: sectionIdx };
        }
        if (costTracker.GetSpend(spendKey) >= overlayConfig.MaxCostPerRunUSD) {
            run.StoppedAtCostCap = true;
            run.SectionsLeft = true;
            return { Interruption: null, LastIndex: sectionIdx };
        }

        const prepared = await prepareSectionExtraction(section, sectionIdx, loop, run, context);
        const step = await commitPreparedSection(prepared, loop, run, context);
        if (step === 'skip-item') {
            return {
                Interruption: Outcome.Skipped(`GraphStage skipped: ${run.UnavailableReason ?? 'no runnable AI model resolved'}`),
                LastIndex: sectionIdx,
            };
        }
        if (step === 'stop') {
            return { Interruption: null, LastIndex: sectionIdx };
        }
        const budgetStop = checkPostCommitBudgetStop(sectionIdx, loop, run);
        if (budgetStop) {
            return budgetStop;
        }
    }
    return { Interruption: null, LastIndex: sections.length - 1 };
}

/**
 * Runs candidate queries + model extraction across up to `concurrency` pending sections in parallel,
 * then validates and persists each completed slot in strict `sectionIdx` order so `SynthesizedResults`,
 * `InRunConceptVectors`, `NextHashes`, and store writes remain sequential and deterministic.
 */
async function extractSectionsConcurrent(
    loop: SectionLoopInputs,
    run: ExtractionRunState,
    context: StageContext,
    concurrency: number,
): Promise<{ Interruption: StageOutcome | null; LastIndex: number }> {
    const { Sections: sections, CostTracker: costTracker, SpendKey: spendKey, OverlayConfig: overlayConfig } = loop;
    const pendingWork: Array<{ Section: GraphExtractionSectionInput; SectionIdx: number }> = [];

    for (let sectionIdx = 0; sectionIdx < sections.length; sectionIdx++) {
        const section = sections[sectionIdx];
        if (context.Signal.aborted) {
            return { Interruption: Outcome.Retry('cancelled during graph concept extraction'), LastIndex: sectionIdx };
        }
        if (!evaluateSectionPreSkip(section, loop, run, context)) {
            pendingWork.push({ Section: section, SectionIdx: sectionIdx });
        }
    }
    if (pendingWork.length === 0) {
        return { Interruption: null, LastIndex: sections.length - 1 };
    }

    const slots: Array<Promise<PreparedSectionOutcome>> = [];
    const settle: Array<(val: PreparedSectionOutcome) => void> = [];
    for (let w = 0; w < pendingWork.length; w++) {
        slots.push(
            new Promise<PreparedSectionOutcome>((resolve) => {
                settle.push(resolve);
            }),
        );
    }

    let nextWorkIdx = 0;
    let stopRequested = false;

    const runWorker = async (): Promise<void> => {
        while (nextWorkIdx < pendingWork.length) {
            const workIdx = nextWorkIdx++;
            const { Section: section, SectionIdx: sectionIdx } = pendingWork[workIdx];
            if (context.Signal.aborted) {
                stopRequested = true;
                settle[workIdx]({ Kind: 'aborted', SectionIdx: sectionIdx });
                continue;
            }
            const trackerCostUnknown = Boolean(costTracker.IsCostUnknown?.(spendKey));
            if (stopRequested || trackerCostUnknown || costTracker.GetSpend(spendKey) >= overlayConfig.MaxCostPerRunUSD) {
                stopRequested = true;
                settle[workIdx]({
                    Kind: 'stop-before',
                    SectionIdx: sectionIdx,
                    CostUnknown: trackerCostUnknown,
                    ItemTriggeredUnknownCost: false,
                });
                continue;
            }
            try {
                const prepared = await prepareSectionExtraction(section, sectionIdx, loop, run, context);
                if (
                    prepared.Kind === 'stop-before' ||
                    prepared.Kind === 'aborted' ||
                    (prepared.Kind === 'extracted' && !prepared.Result.ModelResolved && !prepared.Result.MediaUnsupportedPermanent) ||
                    Boolean(costTracker.IsCostUnknown?.(spendKey)) ||
                    costTracker.GetSpend(spendKey) >= overlayConfig.MaxCostPerRunUSD
                ) {
                    stopRequested = true;
                }
                settle[workIdx](prepared);
            } catch (unexpectedErr) {
                stopRequested = true;
                settle[workIdx]({
                    Kind: 'thrown',
                    SectionIdx: sectionIdx,
                    Section: section,
                    Error: unexpectedErr,
                    HadRecordedCost: false,
                });
            }
        }
    };

    const workerCount = Math.min(concurrency, pendingWork.length);
    const workersPromise = Promise.all(Array.from({ length: workerCount }, () => runWorker()));

    try {
        for (let w = 0; w < pendingWork.length; w++) {
            const outcome = await slots[w];
            if (outcome.Kind === 'aborted') {
                stopRequested = true;
                return { Interruption: Outcome.Retry('cancelled during graph concept extraction'), LastIndex: outcome.SectionIdx };
            }
            const step = await commitPreparedSection(outcome, loop, run, context);
            if (step === 'skip-item') {
                stopRequested = true;
                return {
                    Interruption: Outcome.Skipped(`GraphStage skipped: ${run.UnavailableReason ?? 'no runnable AI model resolved'}`),
                    LastIndex: outcome.SectionIdx,
                };
            }
            if (step === 'stop') {
                stopRequested = true;
                return { Interruption: null, LastIndex: outcome.SectionIdx };
            }
            const budgetStop = checkPostCommitBudgetStop(outcome.SectionIdx, loop, run);
            if (budgetStop) {
                stopRequested = true;
                return budgetStop;
            }
        }
        return { Interruption: null, LastIndex: sections.length - 1 };
    } finally {
        stopRequested = true;
        await workersPromise;
    }
}

/** Extracts each section not already extracted or fatally failed, sequentially or with bounded concurrency. */
export async function ExecuteSectionExtractionLoop(
    loop: SectionLoopInputs,
    run: ExtractionRunState,
    context: StageContext,
): Promise<{ Interruption: StageOutcome | null; LastIndex: number }> {
    const concurrency = resolveGraphSectionConcurrency(context.Configuration);
    if (concurrency > 1) {
        return extractSectionsConcurrent(loop, run, context, concurrency);
    }
    return extractSectionsSequential(loop, run, context);
}
