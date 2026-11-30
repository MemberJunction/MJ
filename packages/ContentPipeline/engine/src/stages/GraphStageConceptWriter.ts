/**
 * @fileoverview Writes one section's validated concepts and edges for {@link GraphStage}.
 *
 * - New concepts are written `Proposed` (Canon rule; Wave 1b invariant).
 * - A concept the model bound to an existing row never changes that row (finding 84): the row's
 *   name, type, tier, text, synonyms and parent stay as they are, and only new proposed edges are
 *   attached to it. When the model's description, specification, type or tier differs from the row,
 *   that text becomes a separate `Proposed` concept named `<Name> (proposed definition <hash>)`, with a
 *   `RelatedTo` edge to the existing concept and a `SourcedFrom` edge to the section. The hash is of the
 *   normalized text, so a re-run with the same text reuses that proposal instead of adding another.
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import type { MJGraphConceptEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type {
    ExistingGraphConceptSeed,
    GraphExtractionSectionInput,
    ResolvedGraphOverlayConfig,
    StageContext,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
} from '@memberjunction/content-pipeline-base';
import type { GraphStageExecutionSummary, GraphStageUpsertStatus, IGraphOverlayStore } from './GraphStage.js';

/** Longest concept name the validator accepts; an alternate-definition name is cut to fit it. */
const MAX_CONCEPT_NAME_LENGTH = 250; // Matches ModelExtractionOutputValidator's name bound

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const CONTENT_CHUNKS_ENTITY = 'MJ: Content Item Chunks';

/** Everything {@link PersistSectionResults} needs besides the concepts and edges themselves. */
export interface SectionWriteContext {
    readonly GraphID: string;
    readonly Section: GraphExtractionSectionInput;
    readonly PromptRunID: string | null;
    readonly TaxonomyMode: ResolvedGraphOverlayConfig['ConceptTaxonomyMode'];
    readonly MaxNewConceptsPerRun: number | null;
    /** Stored definitions of the existing concepts the model could bind to, by lowercased concept ID. */
    readonly BoundConceptsByID: ReadonlyMap<string, ExistingGraphConceptSeed>;
    /** Every concept name in the graph (trimmed, lowercased) to its ID, including this run's. */
    readonly GraphConceptIDByName: ReadonlyMap<string, string>;
    /** Summary rows of this run so far; this section's rows are appended. */
    readonly SynthesizedResults: GraphStageExecutionSummary['SynthesizedResults'];
    /** Concept IDs already written or bound earlier in this run. */
    readonly PersistedConceptIDsThisRun: Set<string>;
    readonly Store: IGraphOverlayStore | null;
    readonly Context: StageContext;
}

/** What one section wrote. */
export interface SectionWriteResult {
    /** New concept rows written (including alternate-definition proposals). */
    readonly ConceptCount: number;
    readonly EdgeCount: number;
}

function normalizeText(value: string | null | undefined): string {
    return (value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * A description or specification counts as offered unless it is empty or just repeats other text the
 * validator copies in when the model gives none (the name; for a specification, the description).
 */
function offeredText(value: string | null | undefined, ...fallbacks: Array<string | null | undefined>): string | null {
    const normalized = normalizeText(value);
    return normalized.length > 0 && !fallbacks.some((f) => normalizeText(f) === normalized) ? normalized : null;
}

function tiersDiffer(concept: SynthesizedGraphConcept, existing: ExistingGraphConceptSeed): boolean {
    if (concept.AuthorityTierID && existing.AuthorityTierID) {
        return !UUIDsEqual(concept.AuthorityTierID, existing.AuthorityTierID);
    }
    return normalizeText(concept.AuthorityTier) !== normalizeText(existing.AuthorityTier);
}

/**
 * True when the model's definition differs from the stored row: an offered description or
 * specification that is not the stored one (normalized), a different concept type, or a different tier.
 */
export function ConceptDefinitionDiffers(concept: SynthesizedGraphConcept, existing: ExistingGraphConceptSeed): boolean {
    const description = offeredText(concept.Description, concept.Name);
    const specification = offeredText(concept.Specification, concept.Name, concept.Description);
    return (
        (description !== null && description !== normalizeText(existing.Description)) ||
        (specification !== null && specification !== normalizeText(existing.Specification)) ||
        normalizeText(concept.ConceptType) !== normalizeText(existing.ConceptType) ||
        tiersDiffer(concept, existing)
    );
}

/** Deterministic name of the proposal carrying a different definition of `existingName`. */
export function AlternateDefinitionConceptName(existingName: string, concept: SynthesizedGraphConcept): string {
    const hash = createHash('sha256')
        .update(
            JSON.stringify([
                normalizeText(concept.Description),
                normalizeText(concept.Specification),
                normalizeText(concept.ConceptType),
                normalizeText(concept.AuthorityTier),
            ]),
            'utf8',
        )
        .digest('hex')
        .slice(0, 8);
    const suffix = ` (proposed definition ${hash})`;
    return `${existingName.trim().slice(0, MAX_CONCEPT_NAME_LENGTH - suffix.length)}${suffix}`;
}

function resolveConceptPlaceholderID(rawID: string, conceptIDByName: ReadonlyMap<string, string>): string {
    if (!rawID.startsWith('concept:')) {
        return rawID;
    }
    const key = rawID.slice('concept:'.length).trim().toLowerCase();
    return conceptIDByName.get(key) ?? rawID;
}

function makeEdge(
    edgeTypeName: string,
    sourceEntityName: string,
    sourceRecordID: string,
    targetEntityName: string,
    targetRecordID: string,
    description: string,
): SynthesizedGraphEdge {
    return {
        EdgeTypeName: edgeTypeName,
        SourceEntityName: sourceEntityName,
        SourceRecordID: sourceRecordID,
        TargetEntityName: targetEntityName,
        TargetRecordID: targetRecordID,
        Weight: 0.75,
        Confidence: 0.7,
        Origin: 'Inferred',
        Description: description,
    };
}

interface PendingConcept {
    Concept: SynthesizedGraphConcept;
    ConceptID: string;
    SummaryStatus: MJGraphConceptEntity['Status'];
    ExtraEdges: SynthesizedGraphEdge[];
}

/**
 * Writes the alternate-definition proposal for a concept bound to `existing` (or finds the one an
 * earlier run wrote for the same text). Returns `null` when the definitions match, in constrained
 * mode, or when the new-concept cap is reached.
 */
async function proposeAlternateDefinition(
    ctx: SectionWriteContext,
    concept: SynthesizedGraphConcept,
    existing: ExistingGraphConceptSeed,
    newConceptBudgetLeft: () => boolean,
): Promise<PendingConcept | null> {
    if (ctx.TaxonomyMode === 'constrained' || !ConceptDefinitionDiffers(concept, existing)) {
        return null;
    }
    const name = AlternateDefinitionConceptName(existing.Name, concept);
    const proposal: SynthesizedGraphConcept = {
        ...concept,
        ExistingConceptID: undefined,
        ExistingStatus: undefined,
        Name: name,
        Synonyms: [],
    };
    let conceptID = ctx.GraphConceptIDByName.get(name.trim().toLowerCase()) ?? null;
    const isNew = conceptID === null;
    if (isNew && !newConceptBudgetLeft()) {
        return null;
    }
    conceptID ??= `ephemeral-concept:${ctx.GraphID}:${name.toLowerCase().replace(/\s+/g, '-')}`;
    if (isNew && !ctx.Context.IsTest && ctx.Store) {
        conceptID = await ctx.Store.UpsertConcept(ctx.GraphID, proposal, 'Proposed', ctx.Context.ContextUser, ctx.Context.Provider);
    }
    return {
        Concept: isNew ? proposal : { ...proposal, ExistingConceptID: conceptID },
        ConceptID: conceptID,
        SummaryStatus: 'Proposed',
        ExtraEdges: [
            makeEdge('RelatedTo', GRAPH_CONCEPTS_ENTITY, conceptID, GRAPH_CONCEPTS_ENTITY, existing.ConceptID, `A proposed definition of '${existing.Name}'`),
            makeEdge('SourcedFrom', GRAPH_CONCEPTS_ENTITY, conceptID, CONTENT_CHUNKS_ENTITY, ctx.Section.SectionID, `'${name}' is taken from this section`),
        ],
    };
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
    const pending: PendingConcept[] = [];
    let conceptCount = 0;
    const newConceptBudgetLeft = (): boolean => {
        if (ctx.MaxNewConceptsPerRun == null) {
            return true;
        }
        const written = ctx.SynthesizedResults.filter((r) => !r.Concept.ExistingConceptID).length + pending.filter((p) => !p.Concept.ExistingConceptID).length;
        return written < ctx.MaxNewConceptsPerRun;
    };

    for (const concept of concepts) {
        const nameKey = concept.Name.trim().toLowerCase();
        if (concept.ExistingConceptID && ctx.PersistedConceptIDsThisRun.has(concept.ExistingConceptID)) {
            resolvedConceptIDByName.set(nameKey, concept.ExistingConceptID);
            continue;
        }
        if (!concept.ExistingConceptID && (ctx.TaxonomyMode === 'constrained' || !newConceptBudgetLeft())) {
            continue;
        }
        let conceptID = concept.ExistingConceptID ?? `ephemeral-concept:${ctx.GraphID}:${concept.Name.toLowerCase().replace(/\s+/g, '-')}`;
        if (!ctx.Context.IsTest && ctx.Store) {
            // For an existing concept this only checks the row is in the graph; it never writes it.
            conceptID = await ctx.Store.UpsertConcept(ctx.GraphID, concept, proposedStatus, ctx.Context.ContextUser, ctx.Context.Provider);
            if (!concept.ExistingConceptID) {
                conceptCount++;
            }
        }
        ctx.PersistedConceptIDsThisRun.add(conceptID);
        resolvedConceptIDByName.set(nameKey, conceptID);
        pending.push({
            Concept: concept,
            ConceptID: conceptID,
            SummaryStatus: concept.ExistingConceptID ? (concept.ExistingStatus ?? proposedStatus) : proposedStatus,
            ExtraEdges: [],
        });

        const existing = concept.ExistingConceptID ? ctx.BoundConceptsByID.get(concept.ExistingConceptID.toLowerCase()) : undefined;
        if (existing) {
            const alternate = await proposeAlternateDefinition(ctx, concept, existing, newConceptBudgetLeft);
            if (alternate) {
                if (!alternate.Concept.ExistingConceptID && !ctx.Context.IsTest && ctx.Store) {
                    conceptCount++;
                }
                ctx.PersistedConceptIDsThisRun.add(alternate.ConceptID);
                pending.push(alternate);
            }
        }
    }

    const resolvedEdges = edges
        .map((edge) => ({
            ...edge,
            SourceRecordID: resolveConceptPlaceholderID(edge.SourceRecordID, resolvedConceptIDByName),
            TargetRecordID: resolveConceptPlaceholderID(edge.TargetRecordID, resolvedConceptIDByName),
        }))
        .filter((edge) => !edge.SourceRecordID.startsWith('concept:') && !edge.TargetRecordID.startsWith('concept:'));

    const emittedEdgeIndices = new Set<number>();
    let edgeCount = 0;
    for (const entry of pending) {
        const matchingEdges: SynthesizedGraphEdge[] = [...entry.ExtraEdges];
        for (let i = 0; i < resolvedEdges.length; i++) {
            const edge = resolvedEdges[i];
            if (!emittedEdgeIndices.has(i) && (edge.SourceRecordID === entry.ConceptID || edge.TargetRecordID === entry.ConceptID)) {
                emittedEdgeIndices.add(i);
                matchingEdges.push(edge);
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
    for (const edge of remainingEdges) {
        const owner = ctx.SynthesizedResults.find((r) => r.ConceptID === edge.SourceRecordID || r.ConceptID === edge.TargetRecordID);
        owner?.Edges.push(edge);
    }
    if (!ctx.Context.IsTest && ctx.Store && remainingEdges.length > 0) {
        const anchorConceptID = pending[0]?.ConceptID ?? remainingEdges[0].TargetRecordID;
        edgeCount += await ctx.Store.UpsertEdges(ctx.GraphID, anchorConceptID, remainingEdges, proposedStatus, ctx.Context.ContextUser, ctx.Context.Provider);
    }

    return { ConceptCount: conceptCount, EdgeCount: edgeCount };
}
