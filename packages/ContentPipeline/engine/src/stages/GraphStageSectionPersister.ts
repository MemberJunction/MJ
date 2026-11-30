/**
 * @fileoverview Validates one section's model output for {@link GraphStage}, logs every rejection, and
 * writes what passed through {@link PersistSectionResults}.
 *
 * @module @memberjunction/content-pipeline
 */

import { UUIDMap, UUIDSet } from '@memberjunction/global';
import type {
    ExistingGraphConceptSeed,
    ExtractSectionConceptsResult,
    GraphAuthorityTierDescriptor,
    GraphConceptTypeDescriptor,
    GraphExtractionEdgeTypeRule,
    GraphExtractionSectionInput,
    ResolvedGraphOverlayConfig,
    SchemaGroundingTarget,
    StageContext,
} from '@memberjunction/content-pipeline-base';
import { EXTRACTION_CONTENT_ITEM_ALIAS, EXTRACTION_SECTION_ALIAS, ValidateModelExtractionOutput } from '../graph/ModelExtractionOutputValidator.js';
import type { IGraphOverlayStore } from './GraphStage.js';
import { PersistSectionResults } from './GraphStageConceptWriter.js';
import { type ExtractionRunState, FailSection } from './GraphStageRunState.js';

/** Lookups loaded once per item and passed to every section. */
export interface SectionRunInputs {
    readonly ConceptTypes: readonly GraphConceptTypeDescriptor[];
    /** Every grounding target the item's readers may see; each section is offered only the relevant ones. */
    readonly GroundingTargets: readonly SchemaGroundingTarget[];
    readonly EdgeTypeRules: readonly GraphExtractionEdgeTypeRule[];
    readonly AuthorityTiers: readonly GraphAuthorityTierDescriptor[];
}

/** One section's model answer and what the model was offered for it. */
export interface SectionAnswer {
    readonly Section: GraphExtractionSectionInput;
    readonly Result: ExtractSectionConceptsResult;
    /** Existing concepts offered for the section (each readable by every reader of its item). */
    readonly Candidates: readonly ExistingGraphConceptSeed[];
    /** Grounding targets offered for the section. */
    readonly GroundingTargets: readonly SchemaGroundingTarget[];
}

/**
 * Finds which of `concepts` every reader of the section's item may read, asking the store only about
 * concepts not yet judged for this item (finding 114). A store without the filter offers nothing (fail
 * closed). A failed read throws (finding 109).
 */
export async function FilterReadableConcepts(
    section: GraphExtractionSectionInput,
    concepts: readonly ExistingGraphConceptSeed[],
    overlayConfig: ResolvedGraphOverlayConfig,
    run: ExtractionRunState,
    store: IGraphOverlayStore | null,
    context: StageContext,
): Promise<ExistingGraphConceptSeed[]> {
    if (concepts.length === 0 || !store?.FilterConceptsReadableByItemReaders) {
        return [];
    }
    const undecided = concepts.filter((c) => !run.ReadableByConceptID.Has(c.ConceptID));
    if (undecided.length > 0) {
        const readable = await store.FilterConceptsReadableByItemReaders(
            overlayConfig.GraphID!,
            overlayConfig.IsCanon,
            section.ContentItemID,
            undecided,
            context.ContextUser,
            context.Provider,
            run.ReadabilityMemo,
        );
        const readableByID = new UUIDMap<ExistingGraphConceptSeed>(readable.map((c) => [c.ConceptID, c] as const));
        for (const concept of undecided) {
            run.ReadableByConceptID.Set(concept.ConceptID, readableByID.Get(concept.ConceptID) ?? null);
        }
    }
    return concepts.map((c) => run.ReadableByConceptID.Get(c.ConceptID) ?? null).filter((c): c is ExistingGraphConceptSeed => c !== null);
}

/**
 * Validates one section's model output, logs every rejection, and writes what passed. Returns `false`
 * (the section's hash is then not saved) when the payload could not be parsed or every entry was
 * rejected (finding 85). A new concept that would take the name of an existing concept the section's
 * readers may not read is not written (finding 82); the reason says only that it was not written, so it
 * does not reveal that a hidden concept exists (finding 115).
 */
export async function ValidateAndPersistSection(
    answer: SectionAnswer,
    graphConcepts: ExistingGraphConceptSeed[],
    shared: SectionRunInputs,
    overlayConfig: ResolvedGraphOverlayConfig,
    run: ExtractionRunState,
    store: IGraphOverlayStore | null,
    context: StageContext,
): Promise<boolean> {
    const { Section: section, Result: rawResult, Candidates: candidates } = answer;
    const validate = (bindable: readonly ExistingGraphConceptSeed[]) =>
        ValidateModelExtractionOutput(
            { concepts: rawResult.Concepts, edges: rawResult.Edges },
            {
                GraphID: overlayConfig.GraphID!,
                ContentItemID: section.ContentItemID,
                ContentSourceID: section.ContentSourceID,
                SectionID: section.SectionID,
                SectionAlias: EXTRACTION_SECTION_ALIAS,
                ContentItemAlias: EXTRACTION_CONTENT_ITEM_ALIAS,
                HeadingPath: section.Hints.HeadingPath,
                AuthorityTier: section.Hints.AuthorityTier ?? overlayConfig.AuthorityTier,
                AuthorityTierID: overlayConfig.AuthorityTierID,
                DocumentTags: section.Hints.Tags,
                ExistingConcepts: bindable,
                ConceptTypes: shared.ConceptTypes,
                GroundingTargets: answer.GroundingTargets,
                EdgeTypeRules: shared.EdgeTypeRules,
            },
        );
    const nameKey = (name: string): string => name.trim().toLowerCase();
    const graphByName = new Map(graphConcepts.map((c) => [nameKey(c.Name), c]));

    // Re-validate unconditionally so custom extractors are held to the same tag and endpoint rules.
    let bindable: readonly ExistingGraphConceptSeed[] = candidates;
    let validated = validate(bindable);
    const candidateIDs = new UUIDSet(candidates.map((c) => c.ConceptID));
    const collided = validated.Concepts.filter((c) => !c.ExistingConceptID)
        .map((c) => graphByName.get(nameKey(c.Name)))
        .filter((c): c is ExistingGraphConceptSeed => c !== undefined && !candidateIDs.Has(c.ConceptID));
    if (collided.length > 0) {
        const readableExtra = await FilterReadableConcepts(section, collided, overlayConfig, run, store, context);
        if (readableExtra.length > 0) {
            bindable = [...candidates, ...readableExtra];
            validated = validate(bindable);
        }
    }
    const blocked = validated.Concepts.filter((c) => !c.ExistingConceptID && graphByName.has(nameKey(c.Name)));
    const conceptsToWrite = validated.Concepts.filter((c) => !blocked.includes(c));

    const reasons = [
        ...(rawResult.RejectionReasons ?? []),
        ...validated.Rejected.map((r) => `${r.Kind} ${r.Summary}: ${r.Reason}`),
        ...blocked.map((c) => `concept '${c.Name}': not written`),
    ];
    run.RejectedEntryCount += (rawResult.RejectedEntryCount ?? 0) + validated.Rejected.length + blocked.length;
    if (reasons.length > 0) {
        run.RejectionReasons.push(...reasons.map((r) => `${section.SectionID}: ${r}`));
        context.Log.Warning(`GraphStage rejected ${reasons.length} entr${reasons.length === 1 ? 'y' : 'ies'} in section '${section.SectionID}': ${reasons.join('; ')}`);
    }
    const extractorRejectedAll = rawResult.Concepts.length === 0 && rawResult.Edges.length === 0 && (rawResult.RejectedEntryCount ?? 0) > 0;
    const stageRejectedAll = validated.Concepts.length === 0 && validated.Edges.length === 0 && validated.Rejected.length > 0;
    if (rawResult.ExtractionFailed === true || extractorRejectedAll || stageRejectedAll) {
        FailSection(run, section.SectionID, reasons.length > 0 ? reasons : ['the extractor reported the extraction as failed'], context);
        return false;
    }

    const startIdx = run.SynthesizedResults.length;
    const written = await PersistSectionResults(
        {
            GraphID: overlayConfig.GraphID!,
            Section: section,
            PromptRunID: rawResult.PromptRunID ?? null,
            TaxonomyMode: overlayConfig.ConceptTaxonomyMode,
            MaxNewConceptsPerRun: overlayConfig.MaxNewConceptsPerRun,
            BoundConceptsByID: new Map(bindable.map((c) => [c.ConceptID.toLowerCase(), c])),
            SynthesizedResults: run.SynthesizedResults,
            PersistedConceptIDsThisRun: run.PersistedConceptIDs,
            Store: store,
            Context: context,
        },
        conceptsToWrite,
        validated.Edges,
    );
    run.PersistedConceptCount += written.ConceptCount;
    run.PersistedEdgeCount += written.EdgeCount;

    for (let i = startIdx; i < run.SynthesizedResults.length; i++) {
        const created = run.SynthesizedResults[i];
        if (created.Concept.ExistingConceptID) {
            continue;
        }
        run.CreatedConceptIDs.Add(created.ConceptID);
        if (!graphByName.has(nameKey(created.Concept.Name))) {
            graphConcepts.push({
                ConceptID: created.ConceptID,
                Name: created.Concept.Name,
                ConceptType: created.Concept.ConceptType,
                Status: created.Status,
                Synonyms: [...created.Concept.Synonyms],
                AuthorityTier: created.Concept.AuthorityTier ?? undefined,
                Description: created.Concept.Description,
                Specification: created.Concept.Specification,
            });
        }
    }
    return true;
}
