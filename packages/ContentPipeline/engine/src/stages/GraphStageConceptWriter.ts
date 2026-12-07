/**
 * @fileoverview Writes one section's validated concepts and edges for {@link GraphStage}.
 *
 * - New concepts are written `Proposed` (Canon rule; Wave 1b invariant).
 * - A concept the model bound to an existing row never changes that row and never adds a concept row
 *   (findings 84 and 108): the model's edges are attached to the existing concept and nothing else is
 *   written for it. A different wording is not written; a real conflict is the `Contradicts` edge the
 *   model proposes.
 * - A new concept's parent is bound only to an existing concept offered for the section or to a concept
 *   written for the same answer (finding 104), and is handed to the store as an ID, never as a name.
 * - Two-phase batched writes (Findings 456 & 461): existing concept bindings are verified in one
 *   batched `LoadConceptsByIDs` lookup, ALL concepts and ALL their `SourcedFrom` edges are written
 *   across the entire batch in Phase 1, and ONLY THEN are inter-concept and concept-to-entity edges
 *   written in Phase 2 (so Concept A -> Concept B and concept-to-entity edges see B's provenance).
 *
 * @module @memberjunction/content-pipeline
 */

import { NormalizeGraphEdgeTypeName, type MJGraphConceptEntity } from '@memberjunction/core-entities';
import { UUIDMap, UUIDSet } from '@memberjunction/global';
import type {
    ExistingGraphConceptSeed,
    GraphExtractionSectionInput,
    ResolvedGraphOverlayConfig,
    StageContext,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
} from '@memberjunction/content-pipeline-base';
import { PROPOSED_SYNONYM_ATTRIBUTE_KEY } from '../graph/CanonConceptMatcher.js';
import type { GraphStageExecutionSummary, GraphStageUpsertStatus, IGraphOverlayStore } from './GraphStage.js';

/** Everything {@link PersistSectionResults} needs besides the concepts and edges themselves. */
export interface SectionWriteContext {
    readonly GraphID: string;
    readonly Section: GraphExtractionSectionInput;
    readonly PromptRunID: string | null;
    /** Model ID (`MJ: AI Models.ID`) that extracted this section's concepts/edges (Finding 594). */
    readonly ProposingModelID?: string | null;
    readonly TaxonomyMode: ResolvedGraphOverlayConfig['ConceptTaxonomyMode'];
    readonly MaxNewConceptsPerRun: number | null;
    /** The existing concepts the model could bind to for this section (offered and readable), by lowercased concept ID. */
    readonly BoundConceptsByID: ReadonlyMap<string, ExistingGraphConceptSeed>;
    /** Summary rows of this run so far; this section's rows are appended. */
    readonly SynthesizedResults: GraphStageExecutionSummary['SynthesizedResults'];
    /** Concept IDs already written or bound earlier in this run. */
    readonly PersistedConceptIDsThisRun: UUIDSet;
    readonly Store: IGraphOverlayStore | null;
    readonly Context: StageContext;
}

/** What one section wrote. */
export interface SectionWriteResult {
    /** New concept rows written. */
    readonly ConceptCount: number;
    readonly EdgeCount: number;
    /** Existing concept bindings resolved across this section (first-time and repeat bindings). */
    readonly MatchedExistingCount: number;
    /** New candidate concepts dropped due to `constrained` taxonomy mode or `MaxNewConceptsPerRun` cap. */
    readonly DroppedTaxonomyOrBudgetCount: number;
    /** New candidate concepts skipped without DB persistence under `IsTest` or storeless mode. */
    readonly SkippedNonPersistModeCount: number;
}

function nameKey(name: string): string {
    return name.trim().toLowerCase();
}

function resolveConceptPlaceholderID(rawID: string, conceptIDByName: ReadonlyMap<string, string>): string {
    if (!rawID.startsWith('concept:')) {
        return rawID;
    }
    return conceptIDByName.get(nameKey(rawID.slice('concept:'.length))) ?? rawID;
}

/**
 * The concepts ordered so a concept whose parent is another concept of the same answer comes after it,
 * so the parent's ID is known when the child is written. A cycle keeps its remaining concepts in order.
 */
export function OrderParentsFirst(concepts: readonly SynthesizedGraphConcept[]): SynthesizedGraphConcept[] {
    const inAnswer = new Set(concepts.map((c) => nameKey(c.Name)));
    const placed = new Set<string>();
    const ordered: SynthesizedGraphConcept[] = [];
    let remaining = [...concepts];
    while (remaining.length > 0) {
        const ready = remaining.filter((c) => !c.ParentConceptName || !inAnswer.has(nameKey(c.ParentConceptName)) || placed.has(nameKey(c.ParentConceptName)));
        const next = ready.length > 0 ? ready : remaining.slice(0, 1);
        for (const concept of next) {
            ordered.push(concept);
            placed.add(nameKey(concept.Name));
        }
        remaining = remaining.filter((c) => !next.includes(c));
    }
    return ordered;
}

interface PendingConcept {
    Concept: SynthesizedGraphConcept;
    ConceptID: string;
    SummaryStatus: MJGraphConceptEntity['Status'];
}

interface AnchoredEdge {
    readonly Edge: SynthesizedGraphEdge;
    readonly AnchorConceptID: string;
}

/**
 * Writes one section's validated concepts and edges in two phases (Findings 456 & 461):
 * 1. Batch-verifies existing concept bindings via `LoadConceptsByIDs` (eliminating per-concept
 *    `RunView`/`InnerLoad` round-trips) and writes all new concepts in parent-first order.
 * 2. Phase 1: writes ALL `SourcedFrom` provenance edges across the entire batch first.
 * 3. Phase 2: writes all inter-concept and concept-to-entity edges only after Phase 1 succeeds.
 *
 * Edges whose concept was skipped (constrained mode, new-concept cap) are dropped, never re-attached.
 */
export async function PersistSectionResults(
    ctx: SectionWriteContext,
    concepts: readonly SynthesizedGraphConcept[],
    edges: readonly SynthesizedGraphEdge[],
): Promise<SectionWriteResult> {
    const proposedStatus: GraphStageUpsertStatus = 'Proposed';
    const resolvedConceptIDByName = new Map<string, string>();
    const offeredIDByName = new Map<string, string>([...ctx.BoundConceptsByID.values()].map((c) => [nameKey(c.Name), c.ConceptID]));
    const pending: PendingConcept[] = [];
    let conceptCount = 0;
    let matchedExistingCount = 0;
    let droppedTaxonomyOrBudgetCount = 0;
    let skippedNonPersistModeCount = 0;
    const newConceptBudgetLeft = (): boolean => {
        if (ctx.MaxNewConceptsPerRun == null) {
            return true;
        }
        const written = ctx.SynthesizedResults.filter((r) => !r.Concept.ExistingConceptID).length + pending.filter((p) => !p.Concept.ExistingConceptID).length;
        return written < ctx.MaxNewConceptsPerRun;
    };

    const orderedConcepts = OrderParentsFirst(concepts);

    // Finding 461: batch-verify existing concept bindings in ONE RunView call instead of N per-concept reads.
    const verifiedExistingIDs = new UUIDSet();
    if (!ctx.Context.IsTest && ctx.Store?.LoadConceptsByIDs) {
        const existingIDsToVerify: string[] = [];
        for (const concept of orderedConcepts) {
            if (concept.ExistingConceptID && !ctx.PersistedConceptIDsThisRun.Has(concept.ExistingConceptID)) {
                existingIDsToVerify.push(concept.ExistingConceptID);
            }
        }
        if (existingIDsToVerify.length > 0) {
            const loadedExisting = await ctx.Store.LoadConceptsByIDs(
                ctx.GraphID,
                existingIDsToVerify,
                ctx.Context.ContextUser,
                ctx.Context.Provider,
            );
            for (const seed of loadedExisting) {
                verifiedExistingIDs.Add(seed.ConceptID);
            }
        }
    }

    for (const concept of orderedConcepts) {
        const key = nameKey(concept.Name);
        if (concept.ExistingConceptID && ctx.PersistedConceptIDsThisRun.Has(concept.ExistingConceptID)) {
            resolvedConceptIDByName.set(key, concept.ExistingConceptID);
            matchedExistingCount++;
            continue;
        }
        if (!concept.ExistingConceptID && (ctx.TaxonomyMode === 'constrained' || !newConceptBudgetLeft())) {
            droppedTaxonomyOrBudgetCount++;
            continue;
        }
        const parentKey = concept.ParentConceptName ? nameKey(concept.ParentConceptName) : null;
        const parentID = !concept.ExistingConceptID && parentKey ? (resolvedConceptIDByName.get(parentKey) ?? offeredIDByName.get(parentKey) ?? null) : null;
        const baseWrite: SynthesizedGraphConcept = concept.ExistingConceptID || parentID ? concept : { ...concept, ParentConceptName: null };
        const conceptProposingModelID = baseWrite.ProposingModelID?.trim() || ctx.ProposingModelID?.trim() || null;
        const toWrite: SynthesizedGraphConcept = conceptProposingModelID
            ? { ...baseWrite, ProposingModelID: conceptProposingModelID }
            : baseWrite;
        let conceptID = concept.ExistingConceptID ?? `ephemeral-concept:${ctx.GraphID}:${concept.Name.toLowerCase().replace(/\s+/g, '-')}`;
        if (!ctx.Context.IsTest && ctx.Store) {
            if (concept.ExistingConceptID && verifiedExistingIDs.Has(concept.ExistingConceptID)) {
                // Already verified in ctx.GraphID via the single batched LoadConceptsByIDs call above.
                conceptID = concept.ExistingConceptID;
                matchedExistingCount++;
            } else {
                // For a new concept this persists it; for an unverified existing concept this throws fail-closed.
                conceptID = await ctx.Store.UpsertConcept(ctx.GraphID, toWrite, proposedStatus, ctx.Context.ContextUser, ctx.Context.Provider, parentID);
                if (!concept.ExistingConceptID) {
                    conceptCount++;
                } else {
                    matchedExistingCount++;
                }
            }
        } else if (concept.ExistingConceptID) {
            matchedExistingCount++;
        } else {
            skippedNonPersistModeCount++;
        }
        ctx.PersistedConceptIDsThisRun.Add(conceptID);
        resolvedConceptIDByName.set(key, conceptID);
        pending.push({
            Concept: toWrite,
            ConceptID: conceptID,
            SummaryStatus: concept.ExistingConceptID ? (concept.ExistingStatus ?? proposedStatus) : proposedStatus,
        });
    }

    const resolvedEdges = resolveEdgesWithDocumentProvenance(ctx, pending, resolvedConceptIDByName, edges);

    // Associate each resolved edge with its owning concept for summary reporting and anchor tracking.
    const edgeIndicesByEndpoint = new UUIDMap<number[]>();
    resolvedEdges.forEach((edge, i) => {
        for (const endpointID of new Set([edge.SourceRecordID, edge.TargetRecordID])) {
            edgeIndicesByEndpoint.Set(endpointID, [...(edgeIndicesByEndpoint.Get(endpointID) ?? []), i]);
        }
    });
    const emittedEdgeIndices = new Set<number>();
    const allAnchoredEdges: AnchoredEdge[] = [];

    for (const entry of pending) {
        const matchingEdges: SynthesizedGraphEdge[] = [];
        for (const i of edgeIndicesByEndpoint.Get(entry.ConceptID) ?? []) {
            if (!emittedEdgeIndices.has(i)) {
                emittedEdgeIndices.add(i);
                matchingEdges.push(resolvedEdges[i]);
                allAnchoredEdges.push({ Edge: resolvedEdges[i], AnchorConceptID: entry.ConceptID });
            }
        }
        ctx.SynthesizedResults.push({
            ConceptID: entry.ConceptID,
            Status: entry.SummaryStatus,
            EdgeStatus: proposedStatus,
            Concept: entry.Concept,
            Edges: matchingEdges,
            PromptRunID: ctx.PromptRunID,
        });
    }

    // Valid edges between concepts written in an earlier section (or grounding targets) of this run.
    const remainingEdges = resolvedEdges.filter((_, idx) => !emittedEdgeIndices.has(idx));
    const resultByConceptID = new UUIDMap<GraphStageExecutionSummary['SynthesizedResults'][number]>();
    for (const result of ctx.SynthesizedResults) {
        if (!resultByConceptID.Has(result.ConceptID)) {
            resultByConceptID.Set(result.ConceptID, result);
        }
    }
    const fallbackAnchor = pending[0]?.ConceptID;
    for (const edge of remainingEdges) {
        const owner = resultByConceptID.Get(edge.SourceRecordID) ?? resultByConceptID.Get(edge.TargetRecordID);
        owner?.Edges.push(edge);
        allAnchoredEdges.push({
            Edge: edge,
            AnchorConceptID: owner?.ConceptID ?? fallbackAnchor ?? edge.TargetRecordID,
        });
    }

    const edgeCount = await persistAnchoredEdgesByPhase(ctx, allAnchoredEdges, fallbackAnchor, proposedStatus);
    return {
        ConceptCount: conceptCount,
        EdgeCount: edgeCount,
        MatchedExistingCount: matchedExistingCount,
        DroppedTaxonomyOrBudgetCount: droppedTaxonomyOrBudgetCount,
        SkippedNonPersistModeCount: skippedNonPersistModeCount,
    };
}

/**
 * Resolves `concept:<name>` endpoint placeholders and attaches section/heuristic chunk provenance
 * (`SourceContentItemID` / `SourceChunkID`) so non-`SourcedFrom` edge proposals cite stored document
 * evidence (Findings 707, 717 & 720).
 */
function resolveEdgesWithDocumentProvenance(
    ctx: SectionWriteContext,
    pending: readonly PendingConcept[],
    resolvedConceptIDByName: ReadonlyMap<string, string>,
    edges: readonly SynthesizedGraphEdge[],
): SynthesizedGraphEdge[] {
    const sectionMediaChunkID = ctx.Section.MediaChunkRanges?.[0]?.ChunkID?.trim() || null;
    const conceptChunkByID = new UUIDMap<string>();
    for (const entry of pending) {
        const chunkID = entry.Concept.Citations?.find((c) => c.ChunkID?.trim())?.ChunkID?.trim();
        if (chunkID) {
            conceptChunkByID.Set(entry.ConceptID, chunkID);
        }
    }

    return edges
        .map((edge) => {
            const sourceRecordID = resolveConceptPlaceholderID(edge.SourceRecordID, resolvedConceptIDByName);
            const targetRecordID = resolveConceptPlaceholderID(edge.TargetRecordID, resolvedConceptIDByName);
            const derivedChunkID =
                edge.SourceChunkID?.trim() ||
                conceptChunkByID.Get(sourceRecordID) ||
                conceptChunkByID.Get(targetRecordID) ||
                sectionMediaChunkID ||
                null;
            return {
                ...edge,
                SourceRecordID: sourceRecordID,
                TargetRecordID: targetRecordID,
                SourceContentItemID: edge.SourceContentItemID?.trim() || ctx.Section.ContentItemID || null,
                SourceChunkID: derivedChunkID,
                ProposingModelID: edge.ProposingModelID?.trim() || ctx.ProposingModelID?.trim() || null,
            };
        })
        .filter((edge) => !edge.SourceRecordID.startsWith('concept:') && !edge.TargetRecordID.startsWith('concept:'));
}

/**
 * Finding 456 / 461 / 717: Phase 1 writes ALL `SourcedFrom` provenance edges across the entire batch
 * FIRST so every newly created concept has its `SourcedFrom` evidence persisted before Phase 2 writes
 * inter-concept, concept-to-entity, or synonym edges.
 */
async function persistAnchoredEdgesByPhase(
    ctx: SectionWriteContext,
    allAnchoredEdges: readonly AnchoredEdge[],
    fallbackAnchor: string | undefined,
    proposedStatus: GraphStageUpsertStatus,
): Promise<number> {
    if (ctx.Context.IsTest || !ctx.Store || allAnchoredEdges.length === 0) {
        return 0;
    }
    const phase1SourcedFrom: SynthesizedGraphEdge[] = [];
    const phase2StandardOther: SynthesizedGraphEdge[] = [];
    const phase2SynonymByAnchor = new UUIDMap<SynthesizedGraphEdge[]>();

    for (const item of allAnchoredEdges) {
        if (NormalizeGraphEdgeTypeName(item.Edge.EdgeTypeName) === 'sourcedfrom') {
            phase1SourcedFrom.push(item.Edge);
        } else if (typeof item.Edge.Attributes?.[PROPOSED_SYNONYM_ATTRIBUTE_KEY] === 'string') {
            const list = phase2SynonymByAnchor.Get(item.AnchorConceptID) ?? [];
            list.push(item.Edge);
            phase2SynonymByAnchor.Set(item.AnchorConceptID, list);
        } else {
            phase2StandardOther.push(item.Edge);
        }
    }

    let edgeCount = 0;
    if (phase1SourcedFrom.length > 0) {
        const phase1Anchor = fallbackAnchor ?? phase1SourcedFrom[0].SourceRecordID;
        edgeCount += await ctx.Store.UpsertEdges(
            ctx.GraphID,
            phase1Anchor,
            phase1SourcedFrom,
            proposedStatus,
            ctx.Context.ContextUser,
            ctx.Context.Provider,
        );
    }

    if (phase2StandardOther.length > 0) {
        const phase2Anchor = fallbackAnchor ?? phase2StandardOther[0].TargetRecordID;
        edgeCount += await ctx.Store.UpsertEdges(
            ctx.GraphID,
            phase2Anchor,
            phase2StandardOther,
            proposedStatus,
            ctx.Context.ContextUser,
            ctx.Context.Provider,
        );
    }

    for (const [anchorConceptID, synonymEdges] of phase2SynonymByAnchor) {
        edgeCount += await ctx.Store.UpsertEdges(
            ctx.GraphID,
            anchorConceptID,
            synonymEdges,
            proposedStatus,
            ctx.Context.ContextUser,
            ctx.Context.Provider,
        );
    }

    return edgeCount;
}
