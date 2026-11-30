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
 *
 * @module @memberjunction/content-pipeline
 */

import type { MJGraphConceptEntity } from '@memberjunction/core-entities';
import { UUIDMap, UUIDSet } from '@memberjunction/global';
import type {
    ExistingGraphConceptSeed,
    GraphExtractionSectionInput,
    ResolvedGraphOverlayConfig,
    StageContext,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
} from '@memberjunction/content-pipeline-base';
import type { GraphStageExecutionSummary, GraphStageUpsertStatus, IGraphOverlayStore } from './GraphStage.js';

/** Everything {@link PersistSectionResults} needs besides the concepts and edges themselves. */
export interface SectionWriteContext {
    readonly GraphID: string;
    readonly Section: GraphExtractionSectionInput;
    readonly PromptRunID: string | null;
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

/**
 * Writes one section's validated concepts and edges and appends a summary row per concept. Edges whose
 * concept was skipped (constrained mode, the new-concept cap) are dropped, never re-attached.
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
    const newConceptBudgetLeft = (): boolean => {
        if (ctx.MaxNewConceptsPerRun == null) {
            return true;
        }
        const written = ctx.SynthesizedResults.filter((r) => !r.Concept.ExistingConceptID).length + pending.filter((p) => !p.Concept.ExistingConceptID).length;
        return written < ctx.MaxNewConceptsPerRun;
    };

    for (const concept of OrderParentsFirst(concepts)) {
        const key = nameKey(concept.Name);
        if (concept.ExistingConceptID && ctx.PersistedConceptIDsThisRun.Has(concept.ExistingConceptID)) {
            resolvedConceptIDByName.set(key, concept.ExistingConceptID);
            continue;
        }
        if (!concept.ExistingConceptID && (ctx.TaxonomyMode === 'constrained' || !newConceptBudgetLeft())) {
            continue;
        }
        const parentKey = concept.ParentConceptName ? nameKey(concept.ParentConceptName) : null;
        const parentID = !concept.ExistingConceptID && parentKey ? (resolvedConceptIDByName.get(parentKey) ?? offeredIDByName.get(parentKey) ?? null) : null;
        const toWrite: SynthesizedGraphConcept = concept.ExistingConceptID || parentID ? concept : { ...concept, ParentConceptName: null };
        let conceptID = concept.ExistingConceptID ?? `ephemeral-concept:${ctx.GraphID}:${concept.Name.toLowerCase().replace(/\s+/g, '-')}`;
        if (!ctx.Context.IsTest && ctx.Store) {
            // For an existing concept this only checks the row is in the graph; it never writes it.
            conceptID = await ctx.Store.UpsertConcept(ctx.GraphID, toWrite, proposedStatus, ctx.Context.ContextUser, ctx.Context.Provider, parentID);
            if (!concept.ExistingConceptID) {
                conceptCount++;
            }
        }
        ctx.PersistedConceptIDsThisRun.Add(conceptID);
        resolvedConceptIDByName.set(key, conceptID);
        pending.push({
            Concept: toWrite,
            ConceptID: conceptID,
            SummaryStatus: concept.ExistingConceptID ? (concept.ExistingStatus ?? proposedStatus) : proposedStatus,
        });
    }

    const resolvedEdges = edges
        .map((edge) => ({
            ...edge,
            SourceRecordID: resolveConceptPlaceholderID(edge.SourceRecordID, resolvedConceptIDByName),
            TargetRecordID: resolveConceptPlaceholderID(edge.TargetRecordID, resolvedConceptIDByName),
        }))
        .filter((edge) => !edge.SourceRecordID.startsWith('concept:') && !edge.TargetRecordID.startsWith('concept:'));

    // Each edge's indices under both endpoint IDs, so each concept finds its edges without a scan.
    const edgeIndicesByEndpoint = new UUIDMap<number[]>();
    resolvedEdges.forEach((edge, i) => {
        for (const endpointID of new Set([edge.SourceRecordID, edge.TargetRecordID])) {
            edgeIndicesByEndpoint.Set(endpointID, [...(edgeIndicesByEndpoint.Get(endpointID) ?? []), i]);
        }
    });
    const emittedEdgeIndices = new Set<number>();
    let edgeCount = 0;
    for (const entry of pending) {
        const matchingEdges: SynthesizedGraphEdge[] = [];
        for (const i of edgeIndicesByEndpoint.Get(entry.ConceptID) ?? []) {
            if (!emittedEdgeIndices.has(i)) {
                emittedEdgeIndices.add(i);
                matchingEdges.push(resolvedEdges[i]);
            }
        }
        if (!ctx.Context.IsTest && ctx.Store && matchingEdges.length > 0) {
            edgeCount += await ctx.Store.UpsertEdges(ctx.GraphID, entry.ConceptID, matchingEdges, proposedStatus, ctx.Context.ContextUser, ctx.Context.Provider);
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
    for (const edge of remainingEdges) {
        const owner = resultByConceptID.Get(edge.SourceRecordID) ?? resultByConceptID.Get(edge.TargetRecordID);
        owner?.Edges.push(edge);
    }
    if (!ctx.Context.IsTest && ctx.Store && remainingEdges.length > 0) {
        const anchorConceptID = pending[0]?.ConceptID ?? remainingEdges[0].TargetRecordID;
        edgeCount += await ctx.Store.UpsertEdges(ctx.GraphID, anchorConceptID, remainingEdges, proposedStatus, ctx.Context.ContextUser, ctx.Context.Provider);
    }

    return { ConceptCount: conceptCount, EdgeCount: edgeCount };
}
