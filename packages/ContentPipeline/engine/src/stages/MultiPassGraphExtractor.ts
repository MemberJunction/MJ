/**
 * @fileoverview Multi-pass extraction: runs a section through the extractor more than once and merges the passes,
 * to raise recall on dense sections.
 *
 * One extraction call per section misses concepts (Wave 1b: 0.54 concept and 0.46 edge recall against targets of
 * 0.70 and 0.50). Google's LangExtract gets its long-document recall from `extraction_passes`: it re-runs
 * extraction and keeps what later passes add. This wrapper does the same for any {@link IGraphModelExtractor}, with
 * one difference: each later pass is told what earlier passes found ({@link GraphExtractionPriorPass}) and asked for
 * what they missed, so the passes do not spend their tokens rediscovering the same concepts.
 *
 * Merging keeps every earlier-pass item and adds only later-pass concepts with a new name and edges with a new
 * (type, source, target). Media sections are extracted once.
 *
 * Cost: every pass is a full model call, so N passes cost up to N times as much. The run's `MaxCostPerRunUSD` is
 * checked before each section, not between its passes, so a run can overshoot the cap by at most one section's
 * extra passes. Passes stop early as soon as one adds nothing new.
 *
 * @module @memberjunction/content-pipeline
 */

import { LogStatus } from '@memberjunction/core';
import { IsPlainObject } from '@memberjunction/global';
import type {
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    GraphExtractionPriorPass,
    IGraphModelExtractor,
    ModelResolutionCheckResult,
    StageContext,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
} from '@memberjunction/content-pipeline-base';
import { CostFromExtractionError } from './GraphExtractionCostTracker.js';

/** Default number of extraction passes per section: one, which is the behaviour before multi-pass existed. */
export const DEFAULT_GRAPH_EXTRACTION_PASSES = 1; // Off by default; multi-pass multiplies model spend

/** Most extraction passes a content source may request per section. */
export const MAX_GRAPH_EXTRACTION_PASSES = 3; // LangExtract's documented long-text setting; returns diminish after that

/**
 * Reads an option across ordered configuration layers (`ContentSourceType` → `ContentSource` → run/stage),
 * checking both `cfg.GraphOverlay[key]` and top-level `cfg[key]` on each layer. Every defined value is
 * validated so an invalid entry in any layer throws immediately rather than silently falling back.
 */
export function ResolveLayeredGraphStageSetting<T>(
    key: string,
    defaultValue: T,
    validate: (raw: unknown) => T,
    ...configurations: Array<StageContext['Configuration'] | undefined>
): T {
    let resolved = defaultValue;
    for (const cfg of configurations) {
        if (!IsPlainObject(cfg)) {
            continue;
        }
        const overlay = IsPlainObject(cfg['GraphOverlay']) ? cfg['GraphOverlay'] : undefined;
        for (const candidate of [overlay?.[key], cfg[key]]) {
            if (candidate !== undefined) {
                resolved = validate(candidate);
            }
        }
    }
    return resolved;
}

/**
 * Reads `GraphExtractionPasses` across ordered configuration layers (`typeConfig → sourceConfig → stageConfig`),
 * honoring both `ContentSource.Configuration` (`GraphExtractionPasses` or `GraphOverlay.GraphExtractionPasses`)
 * and run/stage overrides: an integer from 1 to {@link MAX_GRAPH_EXTRACTION_PASSES}.
 * Throws on any other value so a typo cannot silently triple a run's spend or silently do nothing.
 */
export function ResolveGraphExtractionPasses(
    ...configurations: Array<StageContext['Configuration'] | undefined>
): number {
    return ResolveLayeredGraphStageSetting(
        'GraphExtractionPasses',
        DEFAULT_GRAPH_EXTRACTION_PASSES,
        (raw) => {
            if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > MAX_GRAPH_EXTRACTION_PASSES) {
                throw new Error(`Invalid GraphExtractionPasses '${String(raw)}': must be an integer between 1 and ${MAX_GRAPH_EXTRACTION_PASSES}.`);
            }
            return raw;
        },
        ...configurations,
    );
}

/**
 * Folds the pass count into the extraction prompt fingerprint, so changing `GraphExtractionPasses` re-extracts
 * sections that were extracted under a different count instead of serving them from the section hash cache.
 * A single pass leaves the fingerprint unchanged, so existing caches stay valid.
 */
export function ApplyExtractionPassesToFingerprint(promptFingerprint: string, passes: number): string {
    return passes <= DEFAULT_GRAPH_EXTRACTION_PASSES ? promptFingerprint : `${promptFingerprint}|passes:${passes}`;
}

/** Wraps an extractor so each text section is extracted `passes` times and the passes merged. */
export class MultiPassGraphExtractor implements IGraphModelExtractor {
    constructor(
        private readonly inner: IGraphModelExtractor,
        public readonly Passes: number,
    ) {}

    public CanResolveModel(
        request: Pick<ExtractSectionConceptsRequest, 'OverlayConfig' | 'ContextUser' | 'Provider'>,
    ): Promise<ModelResolutionCheckResult> {
        return this.inner.CanResolveModel(request);
    }

    public async ExtractSection(request: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> {
        let merged = await this.inner.ExtractSection(request);
        if (!this.shouldRunMorePasses(request, merged)) {
            return merged;
        }
        for (let pass = 2; pass <= this.Passes; pass++) {
            if (request.Signal.aborted) {
                break;
            }
            const outcome = await this.runLaterPass(request, merged, pass);
            merged = outcome.Merged;
            if (!outcome.AddedAnything) {
                break;
            }
        }
        return merged;
    }

    private shouldRunMorePasses(request: ExtractSectionConceptsRequest, first: ExtractSectionConceptsResult): boolean {
        const isMediaSection = (request.Section.MediaBlocks?.length ?? 0) > 0;
        return (
            this.Passes > 1 &&
            !isMediaSection &&
            first.ModelResolved &&
            !first.ExtractionFailed &&
            !first.MediaUnsupportedPermanent
        );
    }

    /** Runs one later pass; a failed or thrown pass leaves the earlier passes' result intact, with its cost added. */
    private async runLaterPass(
        request: ExtractSectionConceptsRequest,
        soFar: ExtractSectionConceptsResult,
        pass: number,
    ): Promise<{ Merged: ExtractSectionConceptsResult; AddedAnything: boolean }> {
        const laterRequest: ExtractSectionConceptsRequest = { ...request, PriorPass: BuildPriorPass(soFar, pass, this.Passes) };
        try {
            const result = await this.inner.ExtractSection(laterRequest);
            if (!result.ModelResolved || result.ExtractionFailed) {
                const reasons = (result.RejectionReasons ?? []).map((r) => `pass ${pass}: ${r}`);
                return { Merged: withExtraCost(soFar, result.CostUSD, reasons), AddedAnything: false };
            }
            const merged = MergeExtractionPasses(soFar, result);
            const added = merged.Concepts.length + merged.Edges.length - (soFar.Concepts.length + soFar.Edges.length);
            LogStatus(`[GraphStage] section ${request.Section.SectionID}: extraction pass ${pass}/${this.Passes} added ${added} item(s)`);
            return { Merged: merged, AddedAnything: added > 0 };
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            const cost = err instanceof Error ? CostFromExtractionError(err) : undefined;
            return { Merged: withExtraCost(soFar, cost, [`pass ${pass} failed and was skipped: ${message}`]), AddedAnything: false };
        }
    }
}

/** Summarizes what the passes so far found, for the next pass's prompt. */
export function BuildPriorPass(soFar: ExtractSectionConceptsResult, passNumber: number, totalPasses: number): GraphExtractionPriorPass {
    return {
        PassNumber: passNumber,
        TotalPasses: totalPasses,
        Concepts: soFar.Concepts.map((c) => ({ Name: c.Name, ConceptType: c.ConceptType })),
        Edges: soFar.Edges.map((e) => `${endpointLabel(e.SourceEntityName, e.SourceRecordID)} --${e.EdgeTypeName}--> ${endpointLabel(e.TargetEntityName, e.TargetRecordID)}`),
    };
}

function endpointLabel(entityName: string, recordID: string): string {
    return entityName === 'MJ: Graph Concepts' ? recordID.replace(/^concept:/, '') : `${entityName}:${recordID}`;
}

/**
 * Merges a later pass into the earlier passes' result. Earlier items always win: a later concept is added only
 * when no earlier concept has its name, and a later edge only when no earlier edge joins the same endpoints with
 * the same type. Costs add up; an unknown cost in any pass makes the total unknown.
 */
export function MergeExtractionPasses(
    earlier: ExtractSectionConceptsResult,
    later: ExtractSectionConceptsResult,
): ExtractSectionConceptsResult {
    const conceptKeys = new Set(earlier.Concepts.map(conceptKey));
    const newConcepts = later.Concepts.filter((c) => !conceptKeys.has(conceptKey(c)));
    const edgeKeys = new Set(earlier.Edges.map(edgeKey));
    const newEdges = later.Edges.filter((e) => !edgeKeys.has(edgeKey(e)));
    return {
        ...earlier,
        Concepts: [...earlier.Concepts, ...newConcepts],
        Edges: [...earlier.Edges, ...newEdges],
        CostUSD: addCost(earlier.CostUSD, later.CostUSD),
        RejectedEntryCount: (earlier.RejectedEntryCount ?? 0) + (later.RejectedEntryCount ?? 0),
        RejectionReasons: [...(earlier.RejectionReasons ?? []), ...(later.RejectionReasons ?? [])],
    };
}

function withExtraCost(
    result: ExtractSectionConceptsResult,
    cost: number | null | undefined,
    reasons: readonly string[],
): ExtractSectionConceptsResult {
    return {
        ...result,
        CostUSD: addCost(result.CostUSD, cost),
        RejectionReasons: [...(result.RejectionReasons ?? []), ...reasons],
    };
}

function addCost(previous: number | null | undefined, addition: number | null | undefined): number | null | undefined {
    if (addition === undefined) {
        return previous;
    }
    if (previous === null || addition === null) {
        return null;
    }
    return (previous ?? 0) + addition;
}

function conceptKey(concept: SynthesizedGraphConcept): string {
    return concept.Name.trim().toLowerCase();
}

function edgeKey(edge: SynthesizedGraphEdge): string {
    return [edge.EdgeTypeName, edge.SourceEntityName, edge.SourceRecordID, edge.TargetEntityName, edge.TargetRecordID]
        .map((part) => part.trim().toLowerCase())
        .join('|');
}
