/**
 * @fileoverview Pure transformation, hashing, summary, and outcome-aggregation helpers for
 * {@link ExecuteMultiTargetExtraction} in `GraphStageMultiTarget.ts`.
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import { UUIDMap } from '@memberjunction/global';
import {
    ExistingGraphConceptSeed,
    ExtractSectionConceptsResult,
    GraphExtractionEdgeTypeRule,
    GraphExtractionSectionInput,
    Outcome,
    ResolvedGraphOverlayConfig,
    SchemaGroundingTarget,
    StageContext,
    StageOutcome,
} from '@memberjunction/content-pipeline-base';
import type { GraphStageExecutionSummary } from './GraphStage.js';
import { NormalizeFatalSectionKey } from './GraphStageItemState.js';
import { type ExtractionRunState, FinalGraphOutcome } from './GraphStageRunState.js';

/** Minimal bucket shape needed by hashing and outcome helpers. */
export interface MultiTargetBucketLike {
    readonly GraphID: string;
    readonly Config: ResolvedGraphOverlayConfig;
    readonly CachedHashes: Record<string, string>;
    readonly Sections: readonly GraphExtractionSectionInput[];
    readonly Run: ExtractionRunState;
}

export function FilterGroundingForMode(
    targets: readonly SchemaGroundingTarget[],
    mode: ResolvedGraphOverlayConfig['GroundingMode'],
): SchemaGroundingTarget[] {
    if (mode === 'none' || targets.length === 0) {
        return [];
    }
    if (mode === 'full-canon') {
        return [...targets];
    }
    return targets.filter(
        (t) =>
            t.EntityName === 'MJ: Entities' ||
            t.EntityName === 'MJ: Entity Alternate Base Views' ||
            t.EntityName === 'MJ: Queries',
    );
}

export function PickBroadestGroundingMode(
    modes: readonly ResolvedGraphOverlayConfig['GroundingMode'][],
): ResolvedGraphOverlayConfig['GroundingMode'] {
    if (modes.includes('full-canon')) {
        return 'full-canon';
    }
    if (modes.includes('schema-and-queries')) {
        return 'schema-and-queries';
    }
    return 'none';
}

export function MergeEdgeTypeRules(
    ruleLists: readonly (readonly GraphExtractionEdgeTypeRule[])[],
): GraphExtractionEdgeTypeRule[] {
    const merged: GraphExtractionEdgeTypeRule[] = [];
    const seen = new Set<string>();
    for (const list of ruleLists) {
        for (const rule of list) {
            const key = rule.EdgeTypeName.trim().toLowerCase();
            if (!seen.has(key)) {
                seen.add(key);
                merged.push(rule);
            }
        }
    }
    return merged;
}

/**
 * Strips any existing-concept ID bindings attached during the shared extraction call so each target
 * graph resolves concepts and edges strictly against its OWN existing concepts.
 */
export function StripCrossGraphConceptBindings(
    result: ExtractSectionConceptsResult,
    sharedCandidates: readonly ExistingGraphConceptSeed[],
): ExtractSectionConceptsResult {
    const nameByConceptID = new UUIDMap<string>();
    for (const c of sharedCandidates) {
        nameByConceptID.Set(c.ConceptID, c.Name);
    }
    for (const c of result.Concepts) {
        if (c.ExistingConceptID) {
            nameByConceptID.Set(c.ExistingConceptID, c.Name);
        }
    }
    const rewriteID = (rawID: string): string => {
        const name = nameByConceptID.Get(rawID);
        return name ? `concept:${name}` : rawID;
    };
    return {
        ...result,
        Concepts: result.Concepts.map((c) => ({
            ...c,
            ExistingConceptID: undefined,
            ExistingStatus: undefined,
        })),
        Edges: result.Edges.map((e) => ({
            ...e,
            SourceRecordID: rewriteID(e.SourceRecordID),
            TargetRecordID: rewriteID(e.TargetRecordID),
        })),
    };
}

export function ComputeCombinedSectionHash(buckets: readonly MultiTargetBucketLike[], idx: number): string {
    const parts = buckets.map((b) => `${b.GraphID.toLowerCase()}:${b.Sections[idx]?.ContentHash ?? ''}`);
    return createHash('sha256').update(parts.join('|'), 'utf8').digest('hex');
}

export function SectionCacheKey(section: GraphExtractionSectionInput): string {
    return `sec-${section.Sequence}:${section.SectionID}`;
}

export function HasRemainingSectionForAnyBucket(
    buckets: readonly MultiTargetBucketLike[],
    currentIdx: number,
    existingFatal: ReadonlyMap<string, string>,
    newFatal: ReadonlyMap<string, string>,
): boolean {
    const total = buckets[0]?.Sections.length ?? 0;
    for (let i = Math.max(0, currentIdx + 1); i < total; i++) {
        const baseSec = buckets[0].Sections[i];
        const fatalKey = NormalizeFatalSectionKey(baseSec.SectionID);
        const combinedHash = ComputeCombinedSectionHash(buckets, i);
        if (existingFatal.get(fatalKey) === combinedHash || newFatal.get(fatalKey) === combinedHash) {
            continue;
        }
        const cacheKey = SectionCacheKey(baseSec);
        if (buckets.some((b) => b.CachedHashes[cacheKey] !== b.Sections[i].ContentHash)) {
            return true;
        }
    }
    return false;
}

export function BuildMultiTargetSummary(
    targetSummaries: readonly GraphStageExecutionSummary[],
    targetConfigs: readonly ResolvedGraphOverlayConfig[],
    sharedModelCallCount: number,
    accumulatedCostUSD: number,
): GraphStageExecutionSummary {
    const primary = targetSummaries[0];
    return {
        GraphID: primary.GraphID,
        OverlayConfig: {
            ...primary.OverlayConfig,
            TargetGraphs: targetConfigs,
        },
        SynthesizedResults: targetSummaries.flatMap((s) => s.SynthesizedResults),
        PersistedConceptCount: targetSummaries.reduce((sum, s) => sum + s.PersistedConceptCount, 0),
        PersistedEdgeCount: targetSummaries.reduce((sum, s) => sum + s.PersistedEdgeCount, 0),
        ProcessedSectionCount: Math.max(...targetSummaries.map((s) => s.ProcessedSectionCount), 0),
        CachedSectionCount: Math.min(...targetSummaries.map((s) => s.CachedSectionCount)),
        ModelCallCount: sharedModelCallCount,
        AccumulatedCostUSD: accumulatedCostUSD,
        CostCapUSD: primary.CostCapUSD,
        StoppedAtCostCap: targetSummaries.some((s) => s.StoppedAtCostCap),
        CostUnknown: targetSummaries.some((s) => s.CostUnknown),
        RejectedEntryCount: targetSummaries.reduce((sum, s) => sum + s.RejectedEntryCount, 0),
        RejectionReasons: targetSummaries.flatMap((s) => s.RejectionReasons),
        FailedSections: targetSummaries.flatMap((s) => s.FailedSections),
        TargetSummaries: [...targetSummaries],
        ...(primary.UnavailableReason ? { UnavailableReason: primary.UnavailableReason } : {}),
    };
}

export function CombineTargetOutcomes(
    buckets: readonly MultiTargetBucketLike[],
    targetSummaries: readonly GraphStageExecutionSummary[],
    sharedModelCallCount: number,
    accumulatedCostUSD: number,
    context: StageContext,
): StageOutcome {
    const outcomes = buckets.map((b) => FinalGraphOutcome(b.Run, b.Config, accumulatedCostUSD, b.GraphID, context));
    const retry = outcomes.find((o) => o.Status === 'Retry');
    if (retry) {
        return retry;
    }
    if (outcomes.every((o) => o.Status === 'Failed')) {
        return outcomes[0];
    }
    const totalConcepts = targetSummaries.reduce((sum, s) => sum + s.PersistedConceptCount, 0);
    const totalEdges = targetSummaries.reduce((sum, s) => sum + s.PersistedEdgeCount, 0);
    const message = `extracted into ${buckets.length} target graph(s) (${sharedModelCallCount} shared model call(s), ${totalConcepts} persisted concept(s), ${totalEdges} edge(s))`;
    context.ReportProgress(message);
    return Outcome.Complete(message);
}
